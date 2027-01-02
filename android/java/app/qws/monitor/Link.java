package app.qws.monitor;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** The private line to QWS: the phone's side of src/devicelink.js. Plain Java, so it is tested without a phone. */
final class Link {
  static final int MAX = 4 * 1024 * 1024;
  private static final SecureRandom RANDOM = new SecureRandom();

  // ---------- X25519 (RFC 7748) with limbs of 16 bits, after TweetNaCl. No branch depends on the key. ----------
  private static void carry(long[] o) {
    for (int i = 0; i < 16; i++) {
      o[i] += 1L << 16;
      long c = o[i] >> 16;
      o[i < 15 ? i + 1 : 0] += c - 1 + (i == 15 ? 37 * (c - 1) : 0);
      o[i] -= c << 16;
    }
  }
  private static void swap(long[] p, long[] q, int b) {
    long c = ~((long) b - 1);
    for (int i = 0; i < 16; i++) { long t = c & (p[i] ^ q[i]); p[i] ^= t; q[i] ^= t; }
  }
  private static void add(long[] o, long[] a, long[] b) { for (int i = 0; i < 16; i++) o[i] = a[i] + b[i]; }
  private static void sub(long[] o, long[] a, long[] b) { for (int i = 0; i < 16; i++) o[i] = a[i] - b[i]; }
  private static void mul(long[] o, long[] a, long[] b) {
    long[] t = new long[31];
    for (int i = 0; i < 16; i++) for (int j = 0; j < 16; j++) t[i + j] += a[i] * b[j];
    for (int i = 0; i < 15; i++) t[i] += 38 * t[i + 16];
    System.arraycopy(t, 0, o, 0, 16);
    carry(o);
    carry(o);
  }
  static byte[] x25519(byte[] secret, byte[] point) {
    byte[] z = secret.clone();
    z[31] = (byte) ((z[31] & 127) | 64);
    z[0] &= (byte) 248;
    long[] x = new long[16], a = new long[16], b = new long[16], c = new long[16], d = new long[16], e = new long[16], f = new long[16];
    for (int i = 0; i < 16; i++) x[i] = (point[2 * i] & 255) + ((long) (point[2 * i + 1] & 255) << 8);
    x[15] &= 0x7fff;
    System.arraycopy(x, 0, b, 0, 16);
    a[0] = d[0] = 1;
    long[] n121665 = new long[16];
    n121665[0] = 0xDB41;
    n121665[1] = 1;
    for (int i = 254; i >= 0; i--) {
      int r = (z[i >>> 3] >>> (i & 7)) & 1;
      swap(a, b, r); swap(c, d, r);
      add(e, a, c); sub(a, a, c); add(c, b, d); sub(b, b, d);
      mul(d, e, e); mul(f, a, a); mul(a, c, a); mul(c, b, e);
      add(e, a, c); sub(a, a, c); mul(b, a, a); sub(c, d, f);
      mul(a, c, n121665); add(a, a, d); mul(c, c, a); mul(a, d, f);
      mul(d, b, x); mul(b, e, e);
      swap(a, b, r); swap(c, d, r);
    }
    long[] inv = c.clone();
    for (int i = 253; i >= 0; i--) { mul(inv, inv, inv); if (i != 2 && i != 4) mul(inv, inv, c); }
    mul(a, a, inv);
    return pack(a);
  }
  private static byte[] pack(long[] n) {
    long[] m = new long[16], t = n.clone();
    carry(t); carry(t); carry(t);
    for (int j = 0; j < 2; j++) {
      m[0] = t[0] - 0xffed;
      for (int i = 1; i < 15; i++) { m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1); m[i - 1] &= 0xffff; }
      m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
      int b = (int) ((m[15] >> 16) & 1);
      m[14] &= 0xffff;
      swap(t, m, 1 - b);
    }
    byte[] o = new byte[32];
    for (int i = 0; i < 16; i++) { o[2 * i] = (byte) t[i]; o[2 * i + 1] = (byte) (t[i] >> 8); }
    return o;
  }
  static byte[] publicOf(byte[] secret) { byte[] nine = new byte[32]; nine[0] = 9; return x25519(secret, nine); }
  static byte[] random(int n) { byte[] b = new byte[n]; RANDOM.nextBytes(b); return b; }

  // ---------- small helpers ----------
  static byte[] join(byte[]... parts) {
    ByteArrayOutputStream o = new ByteArrayOutputStream();
    for (byte[] p : parts) o.write(p, 0, p.length);
    return o.toByteArray();
  }
  private static byte[] sha(byte[]... parts) throws Exception {
    MessageDigest d = MessageDigest.getInstance("SHA-256");
    for (byte[] p : parts) d.update(p);
    return d.digest();
  }
  private static byte[] hmac(byte[] key, byte[] data) throws Exception {
    Mac m = Mac.getInstance("HmacSHA256");
    m.init(new SecretKeySpec(key, "HmacSHA256"));
    return m.doFinal(data);
  }
  static String hex(byte[] b) { StringBuilder s = new StringBuilder(); for (byte x : b) s.append(String.format("%02x", x & 255)); return s.toString(); }
  private static byte[] bytes(String json, String name, int n) throws IOException {
    Matcher m = Pattern.compile("\"" + name + "\":\"([0-9a-f]{" + 2 * n + "})\"").matcher(json);
    if (!m.find()) throw new IOException("not understood");
    byte[] b = new byte[n];
    for (int i = 0; i < n; i++) b[i] = (byte) Integer.parseInt(m.group(1).substring(2 * i, 2 * i + 2), 16);
    return b;
  }
  private static byte[] utf(String s) { return s.getBytes(StandardCharsets.UTF_8); }

  /** QWS answered, but not with a message: the session is over. */
  static final class Ended extends IOException { Ended(String m) { super(m); } }

  // ---------- one session with one PC ----------
  private final InetAddress at;
  private final int port;
  private byte[] sid, toQws, toPhone;
  private long n;
  byte[] pc;
  String pin;

  private Link(InetAddress at, int port) { this.at = at; this.port = port; }

  private byte[] post(String path, byte[] body, int wait) throws IOException {
    try (Socket s = new Socket()) {
      s.connect(new InetSocketAddress(at, port), 2500);
      s.getOutputStream().write(join(utf("POST " + path + " HTTP/1.0\r\nHost: " + at.getHostAddress() + "\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n"), body));
      s.getOutputStream().flush();
      InputStream in = s.getInputStream();
      ByteArrayOutputStream all = new ByteArrayOutputStream();
      byte[] b = new byte[16384];
      long end = System.nanoTime() + wait * 1_000_000L; // for all of it, however slowly it comes
      for (int k; ; ) {
        long left = (end - System.nanoTime()) / 1_000_000L;
        if (left <= 0) throw new IOException("too slow");
        s.setSoTimeout((int) left);
        if ((k = in.read(b)) <= 0) break;
        all.write(b, 0, k);
        if (all.size() > MAX) throw new IOException("too much");
      }
      byte[] r = all.toByteArray();
      String head = new String(r, 0, Math.min(r.length, 4096), StandardCharsets.ISO_8859_1);
      int split = head.indexOf("\r\n\r\n");
      if (split < 0 || !head.startsWith("HTTP/1.")) throw new IOException("no answer");
      if (!head.startsWith(" 200", 8)) throw new Ended(head.substring(9, Math.min(12, split)));
      return Arrays.copyOfRange(r, split + 4, r.length);
    }
  }

  static Link hello(InetAddress at, int port, byte[] secret) throws Exception {
    Link l = new Link(at, port);
    byte[] mine = publicOf(secret), rand = random(32);
    String one = new String(l.post("/v2/hello", utf("{\"pub\":\"" + hex(mine) + "\"}"), 6000), StandardCharsets.UTF_8);
    l.sid = bytes(one, "sid", 8);
    l.pc = bytes(one, "pub", 32);
    byte[] promise = bytes(one, "commit", 32);
    String two = new String(l.post("/v2/hello", utf("{\"sid\":\"" + hex(l.sid) + "\",\"rand\":\"" + hex(rand) + "\"}"), 6000), StandardCharsets.UTF_8);
    byte[] theirs = bytes(two, "rand", 32);
    if (!MessageDigest.isEqual(sha(theirs), promise)) throw new IOException("it chose its number after seeing ours");
    byte[] shared = x25519(secret, l.pc);
    byte any = 0;
    for (byte x : shared) any |= x;
    if (any == 0) throw new IOException("a worthless key");
    byte[] prk = hmac(join(rand, theirs), shared), info = join(utf("qws-monitor 2"), mine, l.pc);
    l.toQws = hmac(prk, join(info, new byte[] { 1 }));
    l.toPhone = hmac(prk, join(l.toQws, info, new byte[] { 2 }));
    long v = ByteBuffer.wrap(sha(utf("digits"), mine, l.pc, rand, theirs)).getInt() & 0xffffffffL;
    l.pin = String.format(java.util.Locale.ROOT, "%06d", v % 1_000_000);
    return l;
  }

  /** One message, one answer: 'J' and JSON, or 'P' and a picture. Never sent twice. One at a time: the counter goes up. */
  synchronized byte[] say(String json, int wait) throws Exception {
    if (toQws == null) throw new Ended("over");
    byte[] count = ByteBuffer.allocate(8).putLong(++n).array(), nonce = join(new byte[4], count);
    try {
      Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
      c.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(toQws, "AES"), new GCMParameterSpec(128, nonce));
      c.updateAAD(sid);
      byte[] back = post("/v2/msg", join(sid, count, c.doFinal(utf(json))), wait);
      c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(toPhone, "AES"), new GCMParameterSpec(128, nonce));
      c.updateAAD(sid);
      byte[] plain = c.doFinal(back);
      if (plain.length == 0) throw new Ended("empty");
      return plain;
    } catch (Exception e) {
      toQws = toPhone = null; // QWS was started anew, or something was lost: a new session
      throw e;
    }
  }
}
