// vQFA ACARS window: shows the ACARS screen (ui.html) in a WebView2 window and answers its requests with Engine.cs.
// The screen lives at http://acars.local/, which never touches the network: the window answers every request itself,
// so there's no local web server another program or website could talk to.
// Built by ../build.mjs for the .NET Framework 4.8 that comes with Windows 10/11.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    static Mutex single; static bool owned;

    [STAThread]
    static void Main()
    {
        // One copy at a time: two would both track the flight and file it twice.
        // The setup (installer.iss AppMutex) also uses it to see the app is open.
        using (single = new Mutex(true, Brand.Name + "-ACARS", out owned))
        {
            if (!owned) { MessageBox.Show(Brand.Name + " ACARS is already open.", Brand.Name + " ACARS"); return; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainWindow());
            ReleaseSingleInstance();
        }
    }

    // Just before the app closes for an automatic update, so the setup it started sees it as closed.
    public static void ReleaseSingleInstance() { if (owned) { owned = false; single.ReleaseMutex(); } }
}

class MainWindow : Form
{
    const string Origin = "http://acars.local";
    readonly WebView2 web = new WebView2();
    Engine engine;

    public MainWindow()
    {
        Text = Brand.Name + " ACARS";
        ClientSize = new Size(460, 760);
        MinimumSize = new Size(380, 480);
        BackColor = Color.FromArgb(11, 12, 15);
        StartPosition = FormStartPosition.CenterScreen;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        web.Dock = DockStyle.Fill;
        web.DefaultBackgroundColor = BackColor;
        Controls.Add(web);
        Load += async (s, e) => await StartAsync();
    }

    async Task StartAsync()
    {
        using (var ui = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("ui.html")))
            engine = new Engine(ui.ReadToEnd());
        // Browser data goes to %LOCALAPPDATA%, so the program also works from a read-only folder like Program Files.
        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Brand.Name + "-ACARS", "WebView2");
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                await web.EnsureCoreWebView2Async(await CoreWebView2Environment.CreateAsync(null, data));
                break;
            }
            catch (WebView2RuntimeNotFoundException) when (attempt == 0) { }
            catch (Exception ex)
            {
                MessageBox.Show(this, Brand.Name + " ACARS couldn't open its window: " + ex.Message, Brand.Name + " ACARS", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
                return;
            }
            // Windows 11 and updated Windows 10 already have WebView2; older PCs get it installed here.
            if (MessageBox.Show(this, Brand.Name + " ACARS needs Microsoft's WebView2 Runtime (free, from Microsoft). Install it now?", Brand.Name + " ACARS",
                    MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes || !await InstallWebView2())
            {
                Engine.OpenInBrowser("https://developer.microsoft.com/microsoft-edge/webview2/#download");
                Close();
                return;
            }
        }

        var core = web.CoreWebView2;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.AddWebResourceRequestedFilter(Origin + "/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += async (s, e) =>
        {
            var deferral = e.GetDeferral();
            try
            {
                var request = e.Request;
                string body = "";
                if (request.Content != null) using (var r = new StreamReader(request.Content)) body = r.ReadToEnd();
                var reply = await engine.Handle(request.Method, new Uri(request.Uri).PathAndQuery, body);
                e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(reply.Body)), reply.Status,
                    reply.Status == 200 ? "OK" : "Error", "Content-Type: " + reply.Type + "\r\nCache-Control: no-store");
            }
            catch (Exception ex)
            {
                e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(ex.Message)), 500, "Error", "Content-Type: text/plain");
            }
            finally { deferral.Complete(); }
        };
        // Links to the crew centre (Book a flight, Live map...) open in the pilot's normal browser.
        core.NewWindowRequested += (s, e) => { e.Handled = true; Engine.OpenInBrowser(e.Uri); };
        core.NavigationStarting += (s, e) =>
        {
            if (!e.Uri.StartsWith(Origin + "/", StringComparison.OrdinalIgnoreCase)) { e.Cancel = true; Engine.OpenInBrowser(e.Uri); }
        };
        // The pin button in the screen asks us to stay on top of the simulator.
        core.WebMessageReceived += (s, e) =>
        {
            var message = e.TryGetWebMessageAsString();
            if (message == "chime") { System.Media.SystemSounds.Asterisk.Play(); return; } // a staff reply to a flight message: the page checks Settings > Sounds first
            if (message != "pin") return;
            TopMost = !TopMost;
            core.PostWebMessageAsString(TopMost ? "pinned" : "unpinned");
        };
        core.Navigate(Origin + "/");
    }

    // Windows checks the file's signature and certificate chain (WinVerifyTrust); then the signer must be Microsoft.
    // Reading the certificate alone isn't enough: anyone can embed a self-made one that says "Microsoft Corporation".
    static bool SignedByMicrosoft(string file)
    {
        var info = new WinTrustFileInfo { cbStruct = (uint)Marshal.SizeOf(typeof(WinTrustFileInfo)), pcwszFilePath = file };
        IntPtr pInfo = Marshal.AllocHGlobal(Marshal.SizeOf(info));
        try
        {
            Marshal.StructureToPtr(info, pInfo, false);
            var data = new WinTrustData { cbStruct = (uint)Marshal.SizeOf(typeof(WinTrustData)), dwUIChoice = 2 /* none */,
                fdwRevocationChecks = 0, dwUnionChoice = 1 /* file */, pFile = pInfo, dwStateAction = 0, dwProvFlags = 0x1000 /* safer */ };
            var verifyV2 = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE"); // WINTRUST_ACTION_GENERIC_VERIFY_V2
            if (WinVerifyTrust(IntPtr.Zero, ref verifyV2, ref data) != 0) return false;
            return X509Certificate.CreateFromSignedFile(file).Subject.Contains("O=Microsoft Corporation");
        }
        catch (Exception) { return false; }
        finally { Marshal.FreeHGlobal(pInfo); }
    }

    [DllImport("wintrust.dll", CharSet = CharSet.Unicode)]
    static extern int WinVerifyTrust(IntPtr hwnd, ref Guid action, ref WinTrustData data);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WinTrustFileInfo { public uint cbStruct; public string pcwszFilePath; public IntPtr hFile; public IntPtr pgKnownSubject; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WinTrustData
    {
        public uint cbStruct; public IntPtr pPolicyCallbackData, pSIPClientData; public uint dwUIChoice, fdwRevocationChecks, dwUnionChoice;
        public IntPtr pFile; public uint dwStateAction; public IntPtr hWVTStateData; public string pwszURLReference; public uint dwProvFlags, dwUIContext;
        public IntPtr pSignatureSettings;
    }

    // Microsoft's small WebView2 installer, run only if Windows confirms it's signed by Microsoft. False if it didn't work.
    async Task<bool> InstallWebView2()
    {
        try
        {
            Text = Brand.Name + " ACARS: installing WebView2...";
            string setup = Path.Combine(Path.GetTempPath(), "MicrosoftEdgeWebview2Setup.exe");
            using (var http = new HttpClient())
                File.WriteAllBytes(setup, await http.GetByteArrayAsync("https://go.microsoft.com/fwlink/p/?LinkId=2124703"));
            if (!SignedByMicrosoft(setup)) return false;
            var p = Process.Start(new ProcessStartInfo(setup, "/silent /install") { UseShellExecute = false });
            await Task.Run(() => p.WaitForExit());
            return p.ExitCode == 0;
        }
        catch (Exception) { return false; }
        finally { Text = Brand.Name + " ACARS"; }
    }
}
