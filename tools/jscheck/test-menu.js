/*
 * test-menu.js - proves the maintenance dialogs only open from the menu.
 *
 * Run: cscript //nologo //E:JScript tools\jscheck\test-menu.js
 *
 * The bug this guards against: SpreadsheetApp.getUi() works in a bound script
 * even from the Apps Script editor, so an unguarded alert() there parks the
 * run at "Paused" until it times out and throws away every write it made.
 */

var fso = new ActiveXObject('Scripting.FileSystemObject');
var here = fso.GetParentFolderName(WScript.ScriptFullName);
var repo = fso.GetParentFolderName(fso.GetParentFolderName(here));

function read(path) {
  var f = fso.OpenTextFile(path, 1, false, 0);
  var text = f.AtEndOfStream ? '' : f.ReadAll();
  f.Close();
  return text;
}

eval(read(fso.BuildPath(here, 'es5-shim.js')));

var alerts = [];
var SpreadsheetApp = {
  getUi: function () {
    return {
      ButtonSet: { OK: 'OK' },
      alert: function (title, message, buttons) {
        alerts.push({ title: title, message: message, buttons: buttons });
      }
    };
  }
};

/* Take only the guard helpers out of Setup.gs, so the test needs no sheet. */
var setup = read(fso.BuildPath(repo, 'backend\\Setup.gs'));
var start = setup.indexOf('var FROM_MENU_');
var stop = setup.indexOf('/** Creates every missing tab and column');
if (start < 0 || stop < 0 || stop < start) {
  WScript.Echo('Could not find the menu guard block in Setup.gs');
  WScript.Quit(1);
}
eval(setup.substring(start, stop));

var passed = 0;
var failed = 0;

function check(name, got, want) {
  if (String(got) === String(want)) {
    passed += 1;
  } else {
    failed += 1;
    WScript.Echo('  FAIL  ' + name + ': got ' + got + ', wanted ' + want);
  }
}

/* 1. Run from the editor: no dialog, and the function keeps going. */
alerts = [];
check('editor run opens no dialog', menuAlert_('T', 'M'), false);
check('editor run records no alert', alerts.length, 0);

/* 2. Run from the menu: exactly one dialog, with the text it was given. */
alerts = [];
var returned = fromMenu_(function () {
  return menuAlert_('Item types', '287 item(s) set.');
});
check('menu run opens a dialog', returned, true);
check('menu run alerts once', alerts.length, 1);
check('dialog keeps the title', alerts[0].title, 'Item types');
check('dialog keeps the message', alerts[0].message, '287 item(s) set.');
check('dialog asks for OK only', alerts[0].buttons, 'OK');

/* 3. The flag is per run, not sticky. */
alerts = [];
check('flag is off again afterwards', menuAlert_('T', 'M'), false);
check('still no alert afterwards', alerts.length, 0);

/* 4. A failure inside the menu run must not leave dialogs on. */
alerts = [];
var threw = false;
try {
  fromMenu_(function () { throw new Error('boom'); });
} catch (e) {
  threw = true;
}
check('the error still reaches the caller', threw, true);
check('flag is off after an error', menuAlert_('T', 'M'), false);
check('no alert after an error', alerts.length, 0);

/* 5. fromMenu_ hands back whatever the real function returned. */
check('return value passes through', fromMenu_(function () { return 42; }), 42);

WScript.Echo('');
WScript.Echo(passed + ' passed, ' + failed + ' failed');
WScript.Quit(failed ? 1 : 0);
