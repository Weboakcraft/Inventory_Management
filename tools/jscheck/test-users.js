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
var TABS = { User_Master: [], Item_Master: [] };
function setting(k, d) { return SETTINGS[k] === undefined ? d : SETTINGS[k]; }
function dbRead(t) { return TABS[t] || []; }
function dbFilter(t, p) { return dbRead(t).filter(p); }
function dbFindBy(t, c, v) {
  var r = dbRead(t);
  for (var i = 0; i < r.length; i++) if (String(r[i][c]).toLowerCase() === String(v).toLowerCase()) return r[i];
  return null;
}
function dbFindById(t, id) { return dbFindBy(t, "User ID", id); }
function paginate(rows, p, s) { return { rows: rows, page: 1, pageSize: 50, total: rows.length, totalPages: 1 }; }
function audit() {}
function dbUpdate() {}
function dbInsert() {}
function dbInvalidate() {}
function withLock(f) { return f(); }
var PropertiesService = { getScriptProperties: function () { var s = {};
  return { getProperty: function (k) { return s[k] || null; }, setProperty: function (k, v) { s[k] = v; } }; } };
var Utilities = { getUuid: function () { return "u"; }, computeHmacSha256Signature: function () { return [1]; },
  base64EncodeWebSafe: function () { return "x"; } };
var SpreadsheetApp = { getUi: function () { throw new Error("no ui"); } };

eval(read(B + "Util.gs"));
eval(read(B + "Schema.gs"));
eval(read(B + "Auth.gs"));
eval(read(B + "Users.gs"));

var pass = 0, fail = 0;
function eq(n, got, want) {
  var g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { pass++; WScript.Echo("  ok   " + n); }
  else { fail++; WScript.Echo("  FAIL " + n + "\n       got  " + g + "\n       want " + w); }
}
function threw(n, f, expect) {
  try { f(); fail++; WScript.Echo("  FAIL " + n + "  (no error thrown)"); }
  catch (e) {
    if (expect && String(e.message).indexOf(expect) === -1) {
      fail++; WScript.Echo("  FAIL " + n + "\n       message: " + e.message);
    } else { pass++; WScript.Echo("  ok   " + n); }
  }
}

WScript.Echo("userClean_ - modules are compulsory for everyone but an Admin");
threw("no module refused", function () {
  userClean_({ Name: "Store Clerk", Email: "s@x.in", Role: "Read Only", Modules: [] }, true, null);
}, "at least one module");

eq("one module kept",
   userClean_({ Name: "Store Clerk", Email: "s@x.in", Role: "Read Only", Modules: ["RAW"] }, true, null).Modules,
   "RAW");

eq("admin forced to every module",
   userClean_({ Name: "Boss", Email: "b@x.in", Role: "Admin", Modules: [] }, true, null).Modules,
   MODULE_CODES.join(","));

eq("string modules accepted",
   userClean_({ Name: "Ann", Email: "a@x.in", Role: "Read Only", Modules: "Finished Goods" }, true, null).Modules,
   "FG");

WScript.Echo("userClean_ - the rest of the field checks");
eq("email lowercased",
   userClean_({ Name: "Ann", Email: "MIS@Oakcraft.IN", Role: "Admin" }, true, null).Email, "mis@oakcraft.in");
threw("bad email",  function () { userClean_({ Name: "Ann", Email: "nope", Role: "Admin" }, true, null); }, "valid address");
threw("bad role",   function () { userClean_({ Name: "Ann", Email: "a@x.in", Role: "Wizard" }, true, null); }, "Role must be one of");
threw("no name",    function () { userClean_({ Name: "", Email: "a@x.in", Role: "Admin" }, true, null); }, "Name is required");
threw("short name", function () { userClean_({ Name: "A", Email: "a@x.in", Role: "Admin" }, true, null); }, "too short");
eq("phone +91 stripped",
   userClean_({ Name: "Ab", Email: "a@x.in", Role: "Admin", Phone: "+91 88006 69164" }, true, null).Phone, "8800669164");
threw("short phone", function () {
  userClean_({ Name: "Ab", Email: "a@x.in", Role: "Admin", Phone: "12345" }, true, null); }, "10 digit");
eq("status title-cased",
   userClean_({ Name: "Ab", Email: "a@x.in", Role: "Admin", Status: "inactive" }, true, null).Status, "Inactive");
eq("defaults on create",
   [userClean_({ Name: "Ab", Email: "a@x.in", Modules: ["RAW"] }, true, null).Role,
    userClean_({ Name: "Ab", Email: "a@x.in", Modules: ["RAW"] }, true, null).Status],
   ["Read Only", "Active"]);
eq("edit keeps existing role's modules",
   userClean_({ Name: "Ab" }, false, { Role: "Read Only", Modules: "RAW" }).Name, "Ab");

WScript.Echo("lockout guards");
TABS.User_Master = [
  { "User ID": "U1", "Email": "admin@x.in", "Name": "Only Admin", "Role": "Admin",     "Modules": "RAW,FG", "Status": "Active" },
  { "User ID": "U2", "Email": "store@x.in", "Name": "Store",      "Role": "Read Only", "Modules": "RAW",    "Status": "Active" }
];
eq("one active admin", activeAdmins_().length, 1);
threw("cannot demote the last admin", function () {
  userKeepsAnAdmin_(TABS.User_Master[0], "Read Only", "Active"); }, "only active administrator");
threw("cannot deactivate the last admin", function () {
  userKeepsAnAdmin_(TABS.User_Master[0], "Admin", "Inactive"); }, "only active administrator");

TABS.User_Master.push({ "User ID": "U3", "Email": "two@x.in", "Name": "Second", "Role": "Admin", "Modules": "RAW,FG", "Status": "Active" });
eq("two active admins", activeAdmins_().length, 2);
eq("now demotable", (function () {
  try { userKeepsAnAdmin_(TABS.User_Master[0], "Read Only", "Active"); return "allowed"; }
  catch (e) { return e.message; }
})(), "allowed");

threw("cannot change your own role", function () {
  userNotSelf_({ email: "admin@x.in" }, TABS.User_Master[0], "role"); }, "your own role");
eq("may change somebody else's", (function () {
  try { userNotSelf_({ email: "two@x.in" }, TABS.User_Master[0], "role"); return "allowed"; }
  catch (e) { return e.message; }
})(), "allowed");

WScript.Echo("usersSetModules");
threw("admin's modules come from the role", function () {
  usersSetModules({ id: "U1", modules: ["RAW"] }, { email: "two@x.in" }); }, "administrator");
threw("cannot strip every module", function () {
  usersSetModules({ id: "U2", modules: [] }, { email: "admin@x.in" }); }, "at least one module");
eq("unchanged is reported, not written",
   usersSetModules({ id: "U2", modules: ["RAW"] }, { email: "admin@x.in" }).changed, false);

WScript.Echo("userPublic_ never leaks more than it should");
eq("public keys", Object.keys(userPublic_(TABS.User_Master[1])).join(","),
   "id,name,email,role,phone,status,modules,moduleLabels,modulesStored,allModules,isAdmin,permissions,createdAt,createdBy,modifiedAt,modifiedBy");

WScript.Echo("");
WScript.Echo(pass + " passed, " + fail + " failed");
if (fail) WScript.Quit(1);
