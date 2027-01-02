package app.qws.monitor;

import java.io.File;
import java.io.FileOutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

/** What the screens (assets/app.js) may ask for. Answers are JSON. The phone's key never leaves this class. */
final class Core {
  private final File dir;
  private final String[] extra; // for tests: addresses that are called out to as well
  private final byte[] secret;
  private final Map<Integer, Link> links = new HashMap<>();
  private int last;

  Core(File dir, String... extra) throws Exception {
    this.dir = dir;
    this.extra = extra;
    File f = new File(dir, "key");
    byte[] k = f.exists() ? Files.readAllBytes(f.toPath()) : new byte[0];
    if (k.length != 32) { k = Link.random(32); write("key", k); }
    secret = k;
  }
  private synchronized void write(String name, byte[] b) throws Exception { // whole, or not at all
    File fresh = new File(dir, name + ".new");
    try (FileOutputStream o = new FileOutputStream(fresh)) { o.write(b); o.getFD().sync(); }
    Files.move(fresh.toPath(), new File(dir, name).toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
  }
  static String quote(String s) {
    StringBuilder o = new StringBuilder("\"");
    for (char c : s.toCharArray()) {
      if (c == '"' || c == '\\') o.append('\\').append(c);
      else if (c < 32 || c > 126) o.append(String.format("\\u%04x", (int) c));
      else o.append(c);
    }
    return o.append('"').toString();
  }
  private static String error(Exception e) {
    boolean over = e instanceof Link.Ended;
    return "{\"error\":" + quote(over ? "over" : "none") + ",\"why\":" + quote(String.valueOf(e.getMessage())) + "}";
  }
  /** An IPv4 address as numbers; names are not looked up. */
  static InetAddress address(String ip) throws Exception {
    String[] p = ip.split("\\.", -1);
    byte[] b = new byte[4];
    if (p.length != 4) throw new java.io.IOException("not an address");
    for (int i = 0; i < 4; i++) {
      if (!p[i].matches("\\d{1,3}") || Integer.parseInt(p[i]) > 255) throw new java.io.IOException("not an address");
      b[i] = (byte) Integer.parseInt(p[i]);
    }
    return InetAddress.getByAddress(b);
  }

  String load() { try { return new String(Files.readAllBytes(new File(dir, "pcs.json").toPath()), StandardCharsets.UTF_8); } catch (Exception e) { return "{}"; } }
  String save(String json) { try { write("pcs.json", json.getBytes(StandardCharsets.UTF_8)); return "{\"ok\":true}"; } catch (Exception e) { return error(e); } }

  String find(int port, int ms) {
    Map<String, String> got = new java.util.LinkedHashMap<>();
    try (DatagramSocket s = new DatagramSocket()) {
      s.setBroadcast(true);
      byte[] ask = "QWS-MONITOR?".getBytes(StandardCharsets.US_ASCII);
      Set<InetAddress> to = new LinkedHashSet<>();
      to.add(address("255.255.255.255"));
      try {
        for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) if (n.isUp() && !n.isLoopback()) for (InterfaceAddress a : n.getInterfaceAddresses()) if (a.getBroadcast() != null) to.add(a.getBroadcast());
      } catch (Exception e) { /* the general address is enough then */ }
      for (String x : extra) to.add(address(x));
      for (InetAddress a : to) try { s.send(new DatagramPacket(ask, ask.length, a, port)); } catch (Exception e) { /* no way out there */ }
      long end = System.nanoTime() + ms * 1_000_000L;
      for (long left; (left = (end - System.nanoTime()) / 1_000_000L) > 0 && got.size() < 20;) {
        s.setSoTimeout((int) left);
        DatagramPacket p = new DatagramPacket(new byte[600], 600);
        try { s.receive(p); } catch (SocketTimeoutException e) { break; }
        if (p.getLength() < 600) got.put(p.getAddress().getHostAddress(), new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
      }
    } catch (Exception e) { if (got.isEmpty()) return error(e); }
    StringBuilder o = new StringBuilder("[");
    for (Map.Entry<String, String> g : got.entrySet()) o.append(o.length() > 1 ? "," : "").append("{\"ip\":").append(quote(g.getKey())).append(",\"raw\":").append(quote(g.getValue())).append('}');
    return o.append(']').toString();
  }
  String hello(String ip, int port) {
    try {
      Link l = Link.hello(address(ip), port, secret);
      int id;
      synchronized (links) {
        id = ++last;
        links.put(id, l);
        links.remove(id - 64); // old ones
      }
      return "{\"s\":" + id + ",\"pub\":" + quote(Link.hex(l.pc)) + ",\"pin\":" + quote(l.pin) + "}";
    } catch (Exception e) { return error(e); }
  }
  String say(int s, String json) {
    Link l;
    synchronized (links) { l = links.get(s); }
    if (l == null) return "{\"error\":\"over\"}";
    try {
      byte[] r = l.say(json, json.matches("(?s)\\{\"do\":\"(monitor|chat|picture|screen|pcs|control\",\"op\":\"menu)\".*") ? 12_000 : 45_000); // what is asked all the time does not hold up what the user wants for long
      byte[] rest = java.util.Arrays.copyOfRange(r, 1, r.length);
      if (r[0] == 'P') return "{\"picture\":\"" + Base64.getEncoder().encodeToString(rest) + "\"}";
      return "{\"j\":" + quote(new String(rest, StandardCharsets.UTF_8)) + "}";
    } catch (Exception e) { return error(e); }
  }
}
