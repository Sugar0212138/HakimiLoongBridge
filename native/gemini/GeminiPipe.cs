using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Threading;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Both modes carry Chrome's length-prefixed UTF-8 JSON frames, including on the pipe.
internal static class GeminiPipe {
    const string Origin = "chrome-extension://ijkpkjedecjhhlcgmaghlmfkfoekchpa/";
    const int MaxFrame = 900 * 1024;

    [StructLayout(LayoutKind.Sequential)]
    struct SecurityAttributes {
        public int size;
        public IntPtr descriptor;
        public int inherit;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafePipeHandle CreateNamedPipe(string name, uint mode, uint flags, uint instances,
        uint outSize, uint inSize, uint timeout, ref SecurityAttributes security);

    static NamedPipeServerStream Listen(string name, PipeSecurity acl) {
        var pin = GCHandle.Alloc(acl.GetSecurityDescriptorBinaryForm(), GCHandleType.Pinned);
        try {
            var sa = new SecurityAttributes { size = Marshal.SizeOf(typeof(SecurityAttributes)), descriptor = pin.AddrOfPinnedObject() };
            // Duplex, first instance, byte stream, reject remote clients. Apply the ACL at creation.
            var handle = CreateNamedPipe(@"\\.\pipe\" + name, 0x40080003, 0x8, 1, 65536, 65536, 0, ref sa);
            if (handle.IsInvalid) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
        } finally { pin.Free(); }
    }

    static void ReadExactly(Stream input, byte[] bytes) {
        for (int n = 0; n < bytes.Length;) {
            int count = input.Read(bytes, n, bytes.Length - n);
            if (count == 0) throw new EndOfStreamException();
            n += count;
        }
    }

    static void Pump(Stream input, Stream output, ManualResetEvent connected) {
        var header = new byte[4];
        while (true) {
            ReadExactly(input, header);
            int length = BitConverter.ToInt32(header, 0);
            if (length < 2 || length > MaxFrame) throw new InvalidDataException("Invalid frame length");
            var data = new byte[length];
            ReadExactly(input, data);
            connected.WaitOne();
            output.Write(header, 0, 4);
            output.Write(data, 0, data.Length);
            output.Flush();
        }
    }

    static void Relay(PipeStream pipe, NamedPipeServerStream server) {
        var connected = new ManualResetEvent(server == null);
        // Reading stdin immediately also makes an idle listener exit when its worker dies.
        var writer = new Thread(delegate() {
            try { Pump(Console.OpenStandardInput(), pipe, connected); }
            catch (EndOfStreamException) { Environment.Exit(0); }
            catch (Exception) { Environment.Exit(1); }
        });
        writer.IsBackground = true;
        writer.Start();
        if (server != null) {
            server.WaitForConnection();
            connected.Set();
        }
        Pump(pipe, Console.OpenStandardOutput(), connected);
    }

    static int Main(string[] args) {
        try {
            var sid = WindowsIdentity.GetCurrent().User;
            string name = "ACBridge.Gemini.v1." + sid.Value;
            string test = Environment.GetEnvironmentVariable("ACBRIDGE_PIPE_TEST");
            if (!String.IsNullOrEmpty(test) && System.Text.RegularExpressions.Regex.IsMatch(test, @"^test-[0-9]+$"))
                name += "." + test;
            if (args.Length == 1 && args[0] == "--worker-listen") {
                var acl = new PipeSecurity();
                acl.SetOwner(sid);
                acl.SetAccessRuleProtection(true, false);
                acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
                    PipeAccessRights.FullControl, AccessControlType.Deny));
                acl.AddAccessRule(new PipeAccessRule(sid, PipeAccessRights.FullControl, AccessControlType.Allow));
                using (var pipe = Listen(name, acl)) {
                    Console.Error.WriteLine("LISTENING");
                    Relay(pipe, pipe);
                }
            } else {
                if (args.Length < 1 || args[0] != Origin) return 2;
                using (var pipe = new NamedPipeClientStream(".", name, PipeAccessRights.ReadWrite | PipeAccessRights.ReadPermissions,
                    PipeOptions.Asynchronous, TokenImpersonationLevel.Identification, HandleInheritability.None)) {
                    pipe.Connect(3000);
                    if (!sid.Equals(pipe.GetAccessControl().GetOwner(typeof(SecurityIdentifier)))) return 3;
                    Relay(pipe, null);
                }
            }
            return 0;
        } catch (EndOfStreamException) { return 0; }
        catch (Exception err) { Console.Error.WriteLine(err.Message); return 1; }
    }
}
