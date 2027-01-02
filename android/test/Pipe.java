package app.qws.monitor;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/** For the test: the phone's real connection code, asked over a pipe instead of by the window. */
public final class Pipe {
  public static void main(String[] a) throws Exception {
    Core core = new Core(new File(a[0]), "127.0.0.1", "127.0.0.2", "127.0.0.3");
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    for (String l; (l = in.readLine()) != null;) {
      String[] p = l.split(" ", -1); // id, what, then each argument in base64
      String[] v = new String[p.length];
      for (int i = 2; i < p.length; i++) v[i] = new String(Base64.getDecoder().decode(p[i]), StandardCharsets.UTF_8);
      new Thread(() -> {
        String r = switch (p[1]) {
          case "find" -> core.find(Integer.parseInt(v[2]), Integer.parseInt(v[3]));
          case "hello" -> core.hello(v[2], Integer.parseInt(v[3]));
          case "say" -> core.say(Integer.parseInt(v[2]), v[3]);
          case "load" -> core.load();
          default -> core.save(v[2]);
        };
        synchronized (Pipe.class) { System.out.println(p[0] + " " + r); }
      }).start();
    }
    System.exit(0);
  }
}
