// Talks to the Discord app on this computer, the way Discord's own Rich Presence libraries do: through its local named pipe
// (\\.\pipe\discord-ipc-0 to -9), with frames of [opcode, length, JSON]. Nothing goes over the internet from here, and
// nothing happens if Discord isn't running. Blocking calls: Engine.cs runs them off the window's thread, one at a time.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Web.Script.Serialization;

class DiscordIpc : IDisposable
{
    const int Handshake = 0, Frame = 1, Close = 2;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    NamedPipeClientStream pipe;
    public string AppId { get; private set; }
    public bool Connected { get { var p = pipe; return p != null && p.IsConnected; } }

    // Throws if Discord isn't running or refuses the application ID.
    public void Connect(string appId)
    {
        Dispose();
        for (int i = 0; i < 10 && pipe == null; i++)
        {
            var p = new NamedPipeClientStream(".", "discord-ipc-" + i, PipeDirection.InOut);
            try { p.Connect(100); pipe = p; }
            catch (Exception e) when (e is TimeoutException || e is IOException) { p.Dispose(); }
        }
        if (pipe == null) throw new IOException("Discord isn't running.");
        Write(Handshake, new Dictionary<string, object> { { "v", 1 }, { "client_id", appId } });
        var ready = Read();
        if (Str(ready, "evt") != "READY") { Dispose(); throw new IOException("Discord refused: " + Str(Data(ready), "message")); }
        AppId = appId;
    }

    // activity null clears the status.
    public void SetActivity(Dictionary<string, object> activity)
    {
        var args = new Dictionary<string, object> { { "pid", Process.GetCurrentProcess().Id } };
        if (activity != null) args["activity"] = activity;
        Write(Frame, new Dictionary<string, object> { { "cmd", "SET_ACTIVITY" }, { "args", args }, { "nonce", Guid.NewGuid().ToString() } });
        var reply = Read();
        if (Str(reply, "evt") == "ERROR") throw new InvalidDataException("Discord: " + Str(Data(reply), "message"));
    }

    static string Str(Dictionary<string, object> d, string key) { object v; return d != null && d.TryGetValue(key, out v) && v != null ? v.ToString() : ""; }
    static Dictionary<string, object> Data(Dictionary<string, object> d) { object v; return d != null && d.TryGetValue("data", out v) ? v as Dictionary<string, object> : null; }

    void Write(int op, object payload)
    {
        var body = Encoding.UTF8.GetBytes(Json.Serialize(payload));
        var frame = new byte[8 + body.Length];
        BitConverter.GetBytes(op).CopyTo(frame, 0); // little-endian, as on every Windows PC
        BitConverter.GetBytes(body.Length).CopyTo(frame, 4);
        body.CopyTo(frame, 8);
        pipe.Write(frame, 0, frame.Length);
        pipe.Flush();
    }

    Dictionary<string, object> Read()
    {
        var head = ReadExactly(8);
        int op = BitConverter.ToInt32(head, 0), length = BitConverter.ToInt32(head, 4);
        if (length < 0 || length > 1 << 20) throw new InvalidDataException("Discord sent a bad frame.");
        var body = Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(ReadExactly(length)));
        if (op == Close) { Dispose(); throw new IOException("Discord closed the connection: " + Str(body, "message")); }
        return body;
    }

    byte[] ReadExactly(int count)
    {
        var buf = new byte[count];
        for (int done = 0, n; done < count; done += n)
            if ((n = pipe.Read(buf, done, count - done)) == 0) throw new EndOfStreamException("Discord closed the connection.");
        return buf;
    }

    public void Dispose()
    {
        var p = pipe; pipe = null; AppId = null;
        if (p != null) try { p.Dispose(); } catch { }
    }
}
