using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;

// Windows GUI subsystem: starts the packaged backend without a console or browser.
internal static class SuperPMSilent
{
    [STAThread]
    private static int Main()
    {
        try
        {
            string here = AppDomain.CurrentDomain.BaseDirectory;
            string install = Path.GetFullPath(Path.Combine(here, "..", ".."));
            var info = new ProcessStartInfo
            {
                FileName = Path.Combine(install, "runtime", "node.exe"),
                Arguments = "\"" + Path.Combine(here, "launcher.mjs") + "\" --background",
                WorkingDirectory = install,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables["SUPERPM_INSTALL_ROOT"] = install;
            using (var child = new Process { StartInfo = info })
            {
                child.Start();
                Task<string> stdout = child.StandardOutput.ReadToEndAsync();
                Task<string> stderr = child.StandardError.ReadToEndAsync();
                child.WaitForExit();
                Task.WaitAll(stdout, stderr);
                if (child.ExitCode != 0) Log(stdout.Result + stderr.Result);
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Log(error.Message);
            return 1;
        }
    }

    private static void Log(string message)
    {
        try
        {
            string home = Environment.GetEnvironmentVariable("SUPERPM_HOME");
            if (String.IsNullOrWhiteSpace(home))
                home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "superPM");
            string directory = Path.Combine(home, "logs");
            Directory.CreateDirectory(directory);
            File.AppendAllText(Path.Combine(directory, "autostart-bootstrap.log"), DateTime.UtcNow.ToString("o") + " " + message + Environment.NewLine);
        }
        catch { /* The bootstrap must never display an error dialog at login. */ }
    }
}
