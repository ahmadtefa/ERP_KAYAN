// KAYAN ERP licence report.
//
// A small, self-contained Windows program shipped inside the KAYAN ERP
// installation folder and linked from the Start menu. It reads the licence
// state of this installation and prints it, so the person at the machine can
// see why the program says the licence is not valid and hand the report to
// whoever issued the licence.
//
// It reads and never writes. There is no activation, no renewal, no repair and
// no key handling in this program: changing a licence needs a maintenance key
// signed by the issuer, and that is a separate, deliberate step. A tool that
// can rewrite a licence from any machine would undo the protection the licence
// exists for.
//
// Nothing secret is printed: the report carries the state, the identity and the
// dates, never a key, a token or a payload.
//
// This file is compiled by build-installer.ps1 with the C# compiler that ships
// with the .NET Framework (csc.exe). Keep the source C# 4 compatible: no string
// interpolation, no null-conditional operator, no expression-bodied members.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;

namespace Kayan.License
{
    internal static class Program
    {
        private const string ApiPath = "/api/v1/license/status";

        // The program window finds the server on one of the local ports the
        // installation may have been given. The first one that answers health
        // is the server this installation runs.
        private static readonly int[] CandidatePorts = new int[] { 3000, 3001, 3002, 3003, 3010, 3020 };

        private static int Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            string report = BuildReport();
            Console.WriteLine(report);
            string saved = TrySave(report);
            if (saved != null)
            {
                Console.WriteLine();
                Console.WriteLine("\u062d\u064f\u0641\u0638 \u0627\u0644\u062a\u0642\u0631\u064a\u0631 \u0641\u064a: " + saved);
                Console.WriteLine("Report saved to: " + saved);
            }
            Console.WriteLine();
            Console.WriteLine("\u0647\u0630\u0647 \u0627\u0644\u0623\u062f\u0627\u0629 \u062a\u0642\u0631\u0623 \u0641\u0642\u0637 \u0648\u0644\u0627 \u062a\u063a\u064a\u0651\u0631 \u0623\u064a \u0634\u064a\u0621. / This tool only reads; it changes nothing.");
            Console.WriteLine("\u0627\u0636\u063a\u0637 \u0623\u064a \u0645\u0641\u062a\u0627\u062d \u0644\u0644\u0625\u063a\u0644\u0627\u0642. / Press any key to close.");
            try { Console.ReadKey(true); } catch { }
            return 0;
        }

        private static string BuildReport()
        {
            StringBuilder text = new StringBuilder();
            text.AppendLine("\u062a\u0642\u0631\u064a\u0631 \u062a\u0631\u062e\u064a\u0635 \u0627\u0644\u0645\u0631\u0648\u0647 / KAYAN ERP licence report");
            text.AppendLine("\u0627\u0644\u062a\u0627\u0631\u064a\u062e / When: " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture));
            text.AppendLine();

            int port = -1;
            for (int i = 0; i < CandidatePorts.Length; i++)
            {
                if (AnswersHealth(CandidatePorts[i])) { port = CandidatePorts[i]; break; }
            }
            if (port < 0)
            {
                text.AppendLine("\u0627\u0644\u062e\u0627\u062f\u0645 \u0644\u0627 \u064a\u0639\u0645\u0644 \u0639\u0644\u0649 \u0647\u0630\u0627 \u0627\u0644\u062c\u0647\u0627\u0632\u060c \u0641\u0644\u0645 \u062a\u064f\u0642\u0631\u0623 \u062d\u0627\u0644\u0629 \u0627\u0644\u062a\u0631\u062e\u064a\u0635.");
                text.AppendLine("The local server is not answering, so the licence state was not read.");
                text.AppendLine("\u0634\u063a\u0651\u0644 \u0642\u0627\u0639\u062f\u0629 \u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a \u0645\u0646 \u0642\u0627\u0626\u0645\u0629 \u0627\u0628\u062f\u0623: \u00ab\u062a\u0634\u063a\u064a\u0644 \u0642\u0627\u0639\u062f\u0629 \u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a\u00bb\u060c \u062b\u0645 \u0623\u0639\u062f \u062a\u0634\u063a\u064a\u0644 \u0647\u0630\u0647 \u0627\u0644\u0623\u062f\u0627\u0629.");
                text.AppendLine("Start the database from the Start menu (\"\u062a\u0634\u063a\u064a\u0644 \u0642\u0627\u0639\u062f\u0629 \u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a\"), then run this tool again.");
                return text.ToString();
            }

            text.AppendLine("\u0627\u0644\u062e\u0627\u062f\u0645 / Server: http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + ApiPath);
            string body;
            try
            {
                body = Download("http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + ApiPath);
            }
            catch (Exception error)
            {
                text.AppendLine("\u062a\u0639\u0630\u0651\u0631\u062a \u0642\u0631\u0627\u0621\u0629 \u062d\u0627\u0644\u0629 \u0627\u0644\u062a\u0631\u062e\u064a\u0635: " + Describe(error));
                text.AppendLine("The licence state could not be read: " + Describe(error));
                return text.ToString();
            }

            text.AppendLine();
            text.AppendLine("\u0627\u0644\u062d\u0627\u0644\u0629 / State: " + Read(body, "state"));
            text.AppendLine("\u0645\u0641\u0639\u0651\u0644 \u0628\u0645\u0641\u062a\u0627\u062d\u061f / Configured: " + Read(body, "configured"));
            text.AppendLine("\u0645\u0645\u0646\u0648\u0639 \u0645\u0646 \u0627\u0644\u0639\u0645\u0644\u061f / Blocked: " + Read(body, "blocked"));
            text.AppendLine("\u0648\u0636\u0639 \u0627\u0644\u0625\u0646\u0641\u0627\u0630 / Enforcement: " + Read(body, "enforcement"));
            text.AppendLine("\u0631\u0642\u0645 \u0627\u0644\u062a\u0631\u062e\u064a\u0635 / Licence id: " + Read(body, "licenseId"));
            text.AppendLine("\u0631\u0642\u0645 \u0627\u0644\u062c\u0647\u0627\u0632 / Machine id: " + Read(body, "machineId"));
            text.AppendLine("\u0631\u0642\u0645 \u0627\u0644\u062a\u062b\u0628\u064a\u062a / Install id: " + Read(body, "installId"));
            text.AppendLine("\u064a\u0628\u062f\u0623 / Starts: " + Read(body, "startsAt"));
            text.AppendLine("\u064a\u0646\u062a\u0647\u064a / Expires: " + Read(body, "expiresAt"));
            text.AppendLine("\u062f\u0627\u0626\u0645\u061f / Perpetual: " + Read(body, "perpetual"));
            text.AppendLine("\u0627\u0644\u0623\u064a\u0627\u0645 \u0627\u0644\u0645\u062a\u0628\u0642\u064a\u0629 / Days remaining: " + Read(body, "daysRemaining"));
            text.AppendLine("\u064a\u0646\u062a\u0647\u064a \u0642\u0631\u064a\u0628\u064b\u0627\u061f / Expiring soon: " + Read(body, "expiringSoon"));
            text.AppendLine("\u0627\u0644\u0633\u0627\u0639\u0629 / Clock: " + Read(body, "state", "clock"));
            text.AppendLine("\u0622\u062e\u0631 \u0638\u0647\u0648\u0631 \u0644\u0644\u0633\u0627\u0639\u0629 / Last seen: " + Read(body, "lastSeenAt"));
            text.AppendLine("\u0628\u0635\u0645\u0629 \u0627\u0644\u0645\u0641\u062a\u0627\u062d \u0627\u0644\u0639\u0627\u0645 / Public key fingerprint: " + Read(body, "publicKeyFingerprint"));
            text.AppendLine();
            text.AppendLine("\u0643\u0648\u062f \u0627\u0644\u0637\u0644\u0628 / Request code (\u064a\u064f\u0631\u0633\u0644 \u0644\u0645\u0646 \u0623\u0635\u062f\u0631 \u0627\u0644\u062a\u0631\u062e\u064a\u0635):");
            text.AppendLine(Read(body, "requestCode"));

            // What happened and when: "the licence is invalid" is not an
            // explanation, and whoever receives this report needs one.
            text.AppendLine();
            text.AppendLine("\u0633\u062c\u0644 \u0627\u0644\u062a\u0631\u062e\u064a\u0635 (\u0627\u0644\u0623\u062d\u062f\u062b \u0623\u0648\u0644\u064b\u0627) / Licence history (newest first):");
            try
            {
                string history = Download("http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + "/api/v1/license/history");
                int at = 0;
                int count = 0;
                while (count < 25)
                {
                    int start = history.IndexOf("{", at, StringComparison.Ordinal);
                    if (start < 0) break;
                    int end = history.IndexOf("}", start, StringComparison.Ordinal);
                    if (end < 0) break;
                    string entry = history.Substring(start, end - start + 1);
                    at = end + 1;
                    string type = Read(entry, "type");
                    if (type.StartsWith("(")) continue;
                    string when = Read(entry, "occurredAt");
                    string detail = Read(entry, "detail");
                    text.AppendLine("  - " + when + "  " + type + (detail.StartsWith("(") ? "" : "  (" + detail + ")"));
                    count++;
                }
                if (count == 0) text.AppendLine("  (\u0644\u0627 \u062a\u0648\u062c\u062f \u0623\u062d\u062f\u0627\u062b \u0645\u0633\u062c\u0644\u0629 / no recorded events)");
            }
            catch (Exception error)
            {
                text.AppendLine("  (the history could not be read: " + Describe(error) + ")");
            }
            return text.ToString();
        }

        private static bool AnswersHealth(int port)
        {
            try
            {
                string body = Download("http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + "/api/v1/health");
                return body != null && body.IndexOf("status", StringComparison.OrdinalIgnoreCase) >= 0;
            }
            catch
            {
                return false;
            }
        }

        private static string Download(string url)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.Method = "GET";
            request.Timeout = 5000;
            request.ReadWriteTimeout = 5000;
            request.Proxy = null;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (Stream stream = response.GetResponseStream())
            using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
            {
                return reader.ReadToEnd();
            }
        }

        // Reads one scalar out of the API's own answer. The field is looked up
        // by name, and the value is the string, number, boolean or null that
        // follows it - the report only ever shows those, never a nested object
        // it would have to guess at.
        private static string Read(string json, string field)
        {
            return Read(json, field, null);
        }

        private static string Read(string json, string field, string inside)
        {
            if (json == null) return "(\u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f / absent)";
            int start = 0;
            if (inside != null)
            {
                int at = json.IndexOf("\"" + inside + "\"", StringComparison.Ordinal);
                if (at < 0) return "(\u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f / absent)";
                start = at;
            }
            string needle = "\"" + field + "\"";
            int index = json.IndexOf(needle, start, StringComparison.Ordinal);
            if (index < 0) return "(\u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f / absent)";
            int colon = json.IndexOf(':', index + needle.Length);
            if (colon < 0) return "(\u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f / absent)";
            int i = colon + 1;
            while (i < json.Length && char.IsWhiteSpace(json[i])) i++;
            if (i >= json.Length) return "(\u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f / absent)";
            if (json[i] == '"')
            {
                StringBuilder value = new StringBuilder();
                i++;
                while (i < json.Length && json[i] != '"')
                {
                    if (json[i] == '\\' && i + 1 < json.Length) i++;
                    value.Append(json[i]);
                    i++;
                }
                return value.ToString();
            }
            int end = i;
            while (end < json.Length && json[end] != ',' && json[end] != '}' && json[end] != ']') end++;
            string scalar = json.Substring(i, end - i).Trim();
            return scalar.Length == 0 ? "(\u063a\u064a\u0631 \u0645\u0648\u062c\u0648\u062f / absent)" : scalar;
        }

        private static string Describe(Exception error)
        {
            WebException web = error as WebException;
            if (web != null && web.Response is HttpWebResponse)
            {
                HttpWebResponse response = (HttpWebResponse)web.Response;
                return "HTTP " + ((int)response.StatusCode).ToString(CultureInfo.InvariantCulture) + " " + response.StatusDescription;
            }
            return error.GetType().Name + ": " + error.Message;
        }

        private static string TrySave(string report)
        {
            List<string> folders = new List<string>();
            string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
            if (programData != null && programData.Length > 0)
            {
                folders.Add(Path.Combine(programData, "KAYAN-ERP"));
            }
            folders.Add(Path.GetTempPath());
            for (int i = 0; i < folders.Count; i++)
            {
                try
                {
                    Directory.CreateDirectory(folders[i]);
                    string path = Path.Combine(folders[i], "license-report-" + DateTime.Now.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) + ".txt");
                    File.WriteAllText(path, report, new UTF8Encoding(true));
                    return path;
                }
                catch
                {
                }
            }
            return null;
        }
    }
}
