// Code signatures (Authenticode): once the app is signed, it only installs an update signed by the same publisher.
// That holds even if someone could change the installer on the crew centre's server, since they can't sign as vQFA.
using System;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;

static class Signature
{
    // The publisher (certificate subject) of a file whose signature Windows trusts; null if unsigned, altered or not trusted.
    public static string Publisher(string path)
    {
        if (!Trusted(path)) return null;
        try { return new X509Certificate2(X509Certificate.CreateFromSignedFile(path)).Subject; }
        catch (Exception) { return null; }
    }

    // WinVerifyTrust: the same check Windows makes before running a downloaded program. No prompts, no online revocation check.
    static bool Trusted(string path)
    {
        var file = new FileInfo { pcwszFilePath = path };
        var filePtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(FileInfo)));
        try
        {
            Marshal.StructureToPtr(file, filePtr, false);
            var data = new TrustData { pFile = filePtr };
            return WinVerifyTrust(IntPtr.Zero, GenericVerifyV2, data) == 0;
        }
        catch (Exception) { return false; }
        finally { Marshal.DestroyStructure(filePtr, typeof(FileInfo)); Marshal.FreeHGlobal(filePtr); }
    }

    static readonly Guid GenericVerifyV2 = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE"); // WINTRUST_ACTION_GENERIC_VERIFY_V2

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    class FileInfo // WINTRUST_FILE_INFO
    {
        public int cbStruct = Marshal.SizeOf(typeof(FileInfo));
        public string pcwszFilePath;
        public IntPtr hFile = IntPtr.Zero, pgKnownSubject = IntPtr.Zero;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    class TrustData // WINTRUST_DATA
    {
        public int cbStruct = Marshal.SizeOf(typeof(TrustData));
        public IntPtr pPolicyCallbackData = IntPtr.Zero, pSIPClientData = IntPtr.Zero;
        public int dwUIChoice = 2;          // WTD_UI_NONE
        public int fdwRevocationChecks = 0; // WTD_REVOKE_NONE
        public int dwUnionChoice = 1;       // WTD_CHOICE_FILE
        public IntPtr pFile;
        public int dwStateAction = 0;       // WTD_STATEACTION_IGNORE
        public IntPtr hWVTStateData = IntPtr.Zero;
        public string pwszURLReference = null;
        public int dwProvFlags = 0x1000;    // WTD_CACHE_ONLY_URL_RETRIEVAL: no network
        public int dwUIContext = 0;
        public IntPtr pSignatureSettings = IntPtr.Zero;
    }

    [DllImport("wintrust.dll", CharSet = CharSet.Unicode)]
    static extern int WinVerifyTrust(IntPtr hwnd, [MarshalAs(UnmanagedType.LPStruct)] Guid action, TrustData data);
}
