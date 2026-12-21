// Just enough SimConnect to read the user's aircraft in MSFS 2020/2024, Prepar3D and FSX.
// Speaks SimConnect's wire protocol directly (ported from the node-simconnect package the Node app used), so pilots
// don't need Microsoft's SimConnect.dll. MSFS listens on a named pipe; P3D and FSX on a TCP port.
using System;
using System.IO;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32;

class SimConnect : IDisposable
{
    const int Protocol = 4; // FSX SP2: understood by FSX, P3D and MSFS
    public const uint Float64 = 4, String256 = 9, PeriodVisualFrame = 2, PeriodSecond = 4, UserObject = 0;
    static readonly Encoding Latin1 = Encoding.GetEncoding(28591);

    Stream stream;
    TcpClient tcp;
    int sent;
    public string SimName; // from the sim's reply to "hello", e.g. "KittyHawk" for MSFS

    // Connects and says hello. Throws if no simulator answers.
    public static async Task<SimConnect> Open(string appName)
    {
        var sc = new SimConnect();
        try
        {
            var pipe = new NamedPipeClientStream(".", @"Microsoft Flight Simulator\SimConnect", PipeDirection.InOut, PipeOptions.Asynchronous);
            try { await Task.Run(() => pipe.Connect(500)); sc.stream = pipe; }
            catch { pipe.Dispose(); }
            if (sc.stream == null)
            {
                sc.tcp = new TcpClient();
                await sc.tcp.ConnectAsync("localhost", TcpPort());
                sc.stream = sc.tcp.GetStream();
            }
            var hello = new BinaryWriter(new MemoryStream());
            Str(hello, appName, 256);
            hello.Write(0); hello.Write((byte)0); Str(hello, "XSF", 3);
            hello.Write(10); hello.Write(0); hello.Write(61259); hello.Write(0); // FSX SP2 version
            await sc.Send(0x01, hello);
            var first = sc.Next();
            if (await Task.WhenAny(first, Task.Delay(5000)) != first) throw new TimeoutException("SimConnect didn't answer");
            var open = await first;
            if (open.Item1 != 2) throw new IOException("SimConnect: expected OPEN, got " + open.Item1);
            sc.SimName = ReadStr(open.Item2, 256);
            return sc;
        }
        catch { sc.Dispose(); throw; }
    }

    // P3D and FSX: the port is in the registry (2048 if not).
    static int TcpPort()
    {
        var v = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Microsoft Games\Flight Simulator", "SimConnect_Port_IPv4", null);
        int port;
        return v != null && int.TryParse(v.ToString(), out port) ? port : 2048;
    }

    public Task AddToDataDefinition(uint defineId, string name, string units, uint type)
    {
        var w = new BinaryWriter(new MemoryStream());
        w.Write(defineId); Str(w, name, 256); Str(w, units ?? "", 256); w.Write(type); w.Write(0f); w.Write(0xFFFFFFFF);
        return Send(0x0C, w);
    }

    public Task RequestData(uint requestId, uint defineId, uint period, uint interval)
    {
        var w = new BinaryWriter(new MemoryStream());
        w.Write(requestId); w.Write(defineId); w.Write(UserObject); w.Write(period); w.Write(0); w.Write(0); w.Write(interval); w.Write(0);
        return Send(0x0E, w);
    }

    // Calls onData(requestId, reader at the first value) for each data reply until the sim quits or the connection drops.
    public async Task Run(Action<uint, BinaryReader> onData)
    {
        while (true)
        {
            var m = await Next();
            if (m.Item1 == 3) return; // QUIT
            if (m.Item1 != 8) continue; // only SIMOBJECT_DATA matters here
            uint requestId = m.Item2.ReadUInt32();
            m.Item2.ReadBytes(24); // objectID, defineID, flags, entryNumber, outOf, defineCount
            onData(requestId, m.Item2);
        }
    }

    public static string ReadStr(BinaryReader r, int length)
    {
        var bytes = r.ReadBytes(length);
        int end = Array.IndexOf(bytes, (byte)0);
        return Latin1.GetString(bytes, 0, end < 0 ? bytes.Length : end);
    }

    static void Str(BinaryWriter w, string s, int length)
    {
        var bytes = new byte[length];
        var text = Latin1.GetBytes(s);
        Array.Copy(text, bytes, Math.Min(text.Length, length));
        w.Write(bytes);
    }

    // Header: size, protocol, 0xF0000000 | function, packet number.
    async Task Send(int function, BinaryWriter body)
    {
        var payload = ((MemoryStream)body.BaseStream).ToArray();
        var packet = new byte[16 + payload.Length];
        BitConverter.GetBytes(packet.Length).CopyTo(packet, 0);
        BitConverter.GetBytes(Protocol).CopyTo(packet, 4);
        BitConverter.GetBytes(unchecked((int)0xF0000000) | function).CopyTo(packet, 8);
        BitConverter.GetBytes(sent++).CopyTo(packet, 12);
        payload.CopyTo(packet, 16);
        await stream.WriteAsync(packet, 0, packet.Length);
    }

    // One message from the sim: (type, reader at its data). Header: size, protocol, type.
    async Task<Tuple<int, BinaryReader>> Next()
    {
        var size = await ReadExactly(4);
        var rest = await ReadExactly(BitConverter.ToInt32(size, 0) - 4);
        var r = new BinaryReader(new MemoryStream(rest));
        r.ReadInt32(); // protocol
        return Tuple.Create(r.ReadInt32(), r);
    }

    async Task<byte[]> ReadExactly(int n)
    {
        if (n < 0 || n > 1 << 20) throw new IOException("SimConnect: bad message size");
        var buf = new byte[n];
        for (int got = 0; got < n;)
        {
            int k = await stream.ReadAsync(buf, got, n - got);
            if (k == 0) throw new IOException("SimConnect closed");
            got += k;
        }
        return buf;
    }

    public void Dispose()
    {
        if (stream != null) stream.Dispose();
        if (tcp != null) tcp.Close();
    }
}
