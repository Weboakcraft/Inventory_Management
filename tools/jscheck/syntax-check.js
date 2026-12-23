var fso = new ActiveXObject("Scripting.FileSystemObject");

/* Syntax-checks every backend .gs file by compiling it, without running it.
   Windows has no Node here, and cscript's JScript engine parses the ES5 the
   Apps Script files are written in, which is enough to catch an unbalanced
   brace or a stray comma before anything is pasted into the Script editor.

   It compiles; it does not execute. For behaviour, see test-modules.js and
   test-users.js beside this file.

   Usage:  cscript //nologo //E:JScript tools\\jscheck\\syntax-check.js
*/
var HERE = fso.GetParentFolderName(WScript.ScriptFullName);
var ROOT = fso.GetParentFolderName(fso.GetParentFolderName(HERE));
var dir = fso.GetFolder(fso.BuildPath(ROOT, "backend"));

var e = new Enumerator(dir.Files);
var bad = 0, good = 0;

for (; !e.atEnd(); e.moveNext()) {
  var f = e.item();
  if (f.Name.substr(f.Name.length - 3) !== ".gs") continue;

  var ts = f.OpenAsTextStream(1);
  var src = ts.AtEndOfStream ? "" : ts.ReadAll();
  ts.Close();

  try {
    new Function(src);                 // compiles without running
    WScript.Echo("  ok    " + f.Name);
    good++;
  } catch (err) {
    WScript.Echo("  FAIL  " + f.Name + "  ->  " + err.message);
    bad++;
  }
}

WScript.Echo("");
WScript.Echo(good + " parsed, " + bad + " failed");
if (bad) WScript.Quit(1);
