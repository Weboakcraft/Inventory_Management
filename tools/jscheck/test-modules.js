var fso = new ActiveXObject("Scripting.FileSystemObject");

/* This file lives in tools/jscheck, so the repository root is two levels up.
   Nothing is hardcoded: the harness is run from wherever the repo happens to
   be checked out. */
var HERE = fso.GetParentFolderName(WScript.ScriptFullName);
var ROOT = fso.GetParentFolderName(fso.GetParentFolderName(HERE));
var B = fso.BuildPath(ROOT, "backend") + "\\";

function read(p) { var t = fso.OpenTextFile(p, 1); var s = t.AtEndOfStream ? "" : t.ReadAll(); t.Close(); return s; }
eval(read(fso.BuildPath(HERE, "es5-shim.js")));

var SETTINGS = { DEFAULT_ITEM_TYPE: "Finished Goods" };
var TABS = { Item_Master: [], User_Master: [], Purchase_Details: [] };
function setting(k, d) { return SETTINGS[k] === undefined ? d : SETTINGS[k]; }
function dbRead(t) { return TABS[t] || []; }
function dbFilter(t, p) { var o = [], r = dbRead(t); for (var i = 0; i < r.length; i++) if (p(r[i])) o.push(r[i]); return o; }
function dbFindBy(t, c, v) {
  var r = dbRead(t);
  for (var i = 0; i < r.length; i++) if (String(r[i][c]).toLowerCase() === String(v).toLowerCase()) return r[i];
  return null;
}
var PropertiesService = { getScriptProperties: function () {
  var store = {};
  return { getProperty: function (k) { return store[k] || null; }, setProperty: function (k, v) { store[k] = v; } };
} };
var Utilities = { getUuid: function () { return "uuid"; },
  computeHmacSha256Signature: function () { return [1]; }, base64EncodeWebSafe: function () { return "x"; } };

eval(read(B + "Util.gs"));
eval(read(B + "Auth.gs"));

var pass = 0, fail = 0;
function eq(name, got, want) {
  var g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; WScript.Echo("  ok   " + name); }
  else { fail++; WScript.Echo("  FAIL " + name + "\n       got  " + g + "\n       want " + w); }
}

WScript.Echo("parseModules_");
eq("codes",            parseModules_("RAW,FG"),            ["RAW", "FG"]);
eq("out of order",     parseModules_("FG,RAW"),            ["RAW", "FG"]);
eq("labels",           parseModules_("Raw Material"),      ["RAW"]);
eq("departments",      parseModules_("Store ; Production"),["RAW", "FG"]);
eq("messy case",       parseModules_(" raw ,, fg "),       ["RAW", "FG"]);
eq("duplicates",       parseModules_("RAW,RAW,RAW"),       ["RAW"]);
eq("rubbish dropped",  parseModules_("RAW,ADMIN,x"),       ["RAW"]);
eq("blank",            parseModules_(""),                  []);
eq("null",             parseModules_(null),                []);
eq("three codes",      parseModules_("IMP,RAW,FG"),        ["RAW", "FG", "IMP"]);
eq("import by label",  parseModules_("Imported Finished Goods"), ["IMP"]);
eq("import by dept",   parseModules_("Import"),            ["IMP"]);

WScript.Echo("itemTypeModule_");
eq("raw",              itemTypeModule_("Raw Material"),    "RAW");
eq("finished",         itemTypeModule_("Finished Goods"),  "FG");
eq("case/space",       itemTypeModule_("  raw   material "), "RAW");
eq("blank -> default", itemTypeModule_(""),                "FG");
eq("imported",         itemTypeModule_("Imported Finished Goods"), "IMP");
eq("unknown -> none",  itemTypeModule_("Scrap"),           "");

WScript.Echo("userModules_");
eq("admin gets every module", userModules_({ Role: "Admin", Modules: "" }),        MODULE_CODES);
eq("operator one",     userModules_({ Role: "Read Only", Modules: "RAW" }),        ["RAW"]);
eq("operator imported", userModules_({ Role: "Read Only", Modules: "IMP" }),       ["IMP"]);
eq("operator none",    userModules_({ Role: "Read Only", Modules: "" }),           []);

WScript.Echo("session scope");
TABS.User_Master = [
  { "Email": "admin@x.in",  "Role": "Admin",      "Modules": "",    "Status": "Active", "Name": "Ad",    "User ID": "U1" },
  { "Email": "store@x.in",  "Role": "Read Only",  "Modules": "RAW", "Status": "Active", "Name": "Store", "User ID": "U2" },
  { "Email": "prod@x.in",   "Role": "Read Only",  "Modules": "FG",  "Status": "Active", "Name": "Prod",  "User ID": "U3" },
  { "Email": "imp@x.in",   "Role": "Read Only",  "Modules": "IMP", "Status": "Active", "Name": "Imp",   "User ID": "U4" },
  { "Email": "nobody@x.in", "Role": "Read Only",  "Modules": "",    "Status": "Active", "Name": "No",    "User ID": "U5" }
];
TABS.Item_Master = [
  { "Item ID": "I-RAW",   "Item Name": "Plywood", "Item Type": "Raw Material" },
  { "Item ID": "I-FG",    "Item Name": "Chair",   "Item Type": "Finished Goods" },
  { "Item ID": "I-BLANK", "Item Name": "Old",     "Item Type": "" },
  { "Item ID": "I-IMP",   "Item Name": "Lamp",    "Item Type": "Imported Finished Goods" },
  { "Item ID": "I-ODD",   "Item Name": "Scrap",   "Item Type": "Scrap" }
];
var admin = { email: "admin@x.in" }, store = { email: "store@x.in" },
    prod  = { email: "prod@x.in" },  nobody = { email: "nobody@x.in" },
    imp   = { email: "imp@x.in" };

eq("admin all",        sessionHasAllModules_(admin),        true);
eq("store not all",    sessionHasAllModules_(store),        false);
eq("admin sees all",   allowedItemIds_(admin),              null);
eq("store sees raw",   allowedItemIds_(store),              { "I-RAW": true });
// blank item type reads as the default, so Production sees the legacy item too
eq("prod sees fg+old", allowedItemIds_(prod),               { "I-FG": true, "I-BLANK": true });
eq("import sees imp",  allowedItemIds_(imp),                { "I-IMP": true });
eq("nobody sees none", allowedItemIds_(nobody),             {});

WScript.Echo("requireItemModule_");
function denies(session, item) {
  try { requireItemModule_(session, item); return false; } catch (e) { return true; }
}
eq("store may raw",        denies(store, TABS.Item_Master[0]), false);
eq("store denied fg",      denies(store, TABS.Item_Master[1]), true);
eq("prod may fg",          denies(prod,  TABS.Item_Master[1]), false);
eq("prod denied raw",      denies(prod,  TABS.Item_Master[0]), true);
eq("admin may odd type",   denies(admin, TABS.Item_Master[3]), false);
eq("store denied odd",     denies(store, TABS.Item_Master[3]), true);
eq("import may imported",  denies(imp,   TABS.Item_Master[3]), false);
eq("import denied fg",     denies(imp,   TABS.Item_Master[1]), true);
eq("prod denied imported", denies(prod,  TABS.Item_Master[3]), true);
eq("nobody denied raw",    denies(nobody, TABS.Item_Master[0]), true);

WScript.Echo("allowedDocIds_  (visible only when EVERY line is)");
TABS.Purchase_Details = [
  { "Purchase ID": "P-RAW",   "Item ID": "I-RAW" },
  { "Purchase ID": "P-RAW",   "Item ID": "I-RAW" },
  { "Purchase ID": "P-FG",    "Item ID": "I-FG" },
  { "Purchase ID": "P-MIXED", "Item ID": "I-RAW" },
  { "Purchase ID": "P-MIXED", "Item ID": "I-FG" },
  { "Purchase ID": "P-IMP",   "Item ID": "I-IMP" },
  { "Purchase ID": "P-FGIMP", "Item ID": "I-FG" },
  { "Purchase ID": "P-FGIMP", "Item ID": "I-IMP" }
];
eq("admin all docs",   allowedDocIds_(admin, "Purchase_Details", "Purchase ID"), null);
eq("store: raw only",  allowedDocIds_(store, "Purchase_Details", "Purchase ID"), { "P-RAW": true });
eq("prod: fg only",    allowedDocIds_(prod,  "Purchase_Details", "Purchase ID"), { "P-FG": true });
eq("import: imp only", allowedDocIds_(imp,   "Purchase_Details", "Purchase ID"), { "P-IMP": true });
eq("nobody: none",     allowedDocIds_(nobody, "Purchase_Details", "Purchase ID"), {});

WScript.Echo("requireDocModule_ / requireAllModules_");
function deniesDoc(s, id) {
  try { requireDocModule_(s, "Purchase_Details", "Purchase ID", id, "Purchase"); return false; }
  catch (e) { return true; }
}
eq("store may P-RAW",      deniesDoc(store, "P-RAW"),   false);
eq("store denied P-MIXED", deniesDoc(store, "P-MIXED"), true);
eq("admin may P-MIXED",    deniesDoc(admin, "P-MIXED"), false);
// a bill holding both finished and imported stock belongs to neither alone
eq("prod denied P-FGIMP",   deniesDoc(prod, "P-FGIMP"), true);
eq("import denied P-FGIMP", deniesDoc(imp,  "P-FGIMP"), true);
eq("import may P-IMP",      deniesDoc(imp,  "P-IMP"),   false);

function deniesAll(s) { try { requireAllModules_(s, "GST"); return false; } catch (e) { return true; } }
eq("admin may company",    deniesAll(admin), false);
eq("store denied company", deniesAll(store), true);
eq("import denied company", deniesAll(imp), true);

WScript.Echo("publicUser_ / modulesToCell_");
eq("admin public", publicUser_(TABS.User_Master[0]).modules, MODULE_CODES);
eq("store public", publicUser_(TABS.User_Master[1]).moduleLabels, ["Raw Material"]);
eq("store allModules flag", publicUser_(TABS.User_Master[1]).allModules, false);
eq("cell from array", modulesToCell_(["FG", "RAW", "FG"]), "RAW,FG");
eq("cell keeps module order", modulesToCell_(["IMP", "FG", "RAW"]), "RAW,FG,IMP");
eq("cell from junk",  modulesToCell_(["nonsense"]), "");

WScript.Echo("");
WScript.Echo(pass + " passed, " + fail + " failed");
if (fail) WScript.Quit(1);
