# The text box Dictation pastes into, driven by one-line commands on stdin. Times are QPC nanoseconds, the clock the app's timing marks use.
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System; using System.Diagnostics; using System.Runtime.InteropServices; using System.Threading; using System.Windows.Forms;
public static class Target {
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  static string Ns(long t) { long f = Stopwatch.Frequency; return ((t / f) * 1000000000L + (t % f) * 1000000000L / f).ToString(); }
  static string Q(string s) { return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n") + "\""; }
  static void Emit(string s) { lock (typeof(Target)) { Console.Out.WriteLine(s); Console.Out.Flush(); } }
  static void Press(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  static long keyAt; static AutoResetEvent key = new AutoResetEvent(false);
  public static void Run() {
    var form = new Form { Text = "perf-target", TopMost = true, Width = 700, Height = 160 };
    var box = new TextBox { Multiline = true, Dock = DockStyle.Fill }; form.Controls.Add(box);
    box.TextChanged += delegate { Emit("{\"ns\":\"" + Ns(Stopwatch.GetTimestamp()) + "\",\"text\":" + Q(box.Text) + "}"); };
    box.KeyDown += delegate (object s, KeyEventArgs e) { if (e.KeyCode == Keys.A) { keyAt = Stopwatch.GetTimestamp(); e.SuppressKeyPress = true; key.Set(); } };
    form.Shown += delegate {
      new Thread(delegate () {
        Emit("{\"ready\":true}");
        for (string line; (line = Console.In.ReadLine()) != null; ) {
          string c = line.Trim();
          if (c == "focus") form.Invoke(new Action(delegate { form.Activate(); SetForegroundWindow(form.Handle); box.Focus(); Emit("{\"focused\":" + (GetForegroundWindow() == form.Handle ? "true" : "false") + "}"); }));
          else if (c == "clear") form.Invoke(new Action(delegate { box.Text = "x"; box.Text = ""; }));
          else if (c.StartsWith("copy ")) form.Invoke(new Action(delegate { Clipboard.SetText(c.Substring(5)); Emit("{\"copied\":" + Q(c.Substring(5)) + "}"); }));
          else if (c == "clipboard") form.Invoke(new Action(delegate { Emit("{\"clipboard\":" + Q(Clipboard.GetText()) + "}"); }));
          else if (c == "f3") { long t = Stopwatch.GetTimestamp(); Press(0x72); Emit("{\"f3\":\"" + Ns(t) + "\"}"); }
          else if (c == "f2") { long t = Stopwatch.GetTimestamp(); Press(0x71); Emit("{\"f2\":\"" + Ns(t) + "\"}"); }
          else if (c.StartsWith("type ")) {
            int n = int.Parse(c.Substring(5)); var ms = new System.Text.StringBuilder();
            for (int i = 0; i < n; i++) {
              key.Reset(); long t = Stopwatch.GetTimestamp(); keybd_event(0x41, 0, 0, UIntPtr.Zero);
              bool ok = key.WaitOne(3000);
              ms.Append(i == 0 ? "" : ",").Append(ok ? ((keyAt - t) * 1000.0 / Stopwatch.Frequency).ToString("F3", System.Globalization.CultureInfo.InvariantCulture) : "null");
              keybd_event(0x41, 0, 2, UIntPtr.Zero); Thread.Sleep(60);
            }
            Emit("{\"typed\":[" + ms + "]}");
          }
        }
        form.BeginInvoke(new Action(form.Close));
      }) { IsBackground = true }.Start();
    };
    Application.Run(form);
  }
}
'@
[Target]::Run()
