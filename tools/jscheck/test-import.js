/*
 * test-import.js - proves the raw material import decides the right thing
 * before it is ever pointed at a real sheet.
 *
 * Run: cscript //nologo //E:JScript tools\jscheck\test-import.js
 *
 * Only the pure half of Import.gs is exercised here: the name tidying, the
 * item code it invents, and importPlanRows_, which decides what would be
 * created, skipped or reported. Nothing in those reads a sheet, so the whole
 * decision can be checked against a fixture.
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

/* The handful of helpers Import.gs leans on, and nothing else. */
function str(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function num(v) {
  if (v === null || v === undefined || v === '') return 0;
  var n = Number(String(v).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
}
var MODULES = {
  RAW: { code: 'RAW', label: 'Raw Material', itemType: 'Raw Material' },
  FG:  { code: 'FG',  label: 'Finished Goods', itemType: 'Finished Goods' }
};

/* Import.gs calls SpreadsheetApp and dbRead only inside the functions this
   test does not touch, so evaluating the whole file is safe. */
eval(read(fso.BuildPath(repo, 'backend\\Import.gs')));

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

/* ---------- names ---------- */

check('trailing space goes', importNormName_('Duplex Box Big '), 'Duplex Box Big');
check('double space closes up', importNormName_('TOKRA  BIG RED PLY'), 'TOKRA BIG RED PLY');
check('blank stays blank', importNormName_('   '), '');
check('null is safe', importNormName_(null), '');
check('key is upper case', importNameKey_(' Net fabric '), 'NET FABRIC');
check('key ignores spacing', importNameKey_('TOKRA  BIG'), importNameKey_('tokra big'));

/* ---------- codes ---------- */

check('code from a name', importItemCode_('Net fabric'), 'NET-FABRIC');
check('punctuation becomes one dash',
      importItemCode_('SPINAL RED/BLACK BACK'), 'SPINAL-RED-BLACK-BACK');
check('brackets do not leave dashes at the end',
      importItemCode_('STAR BASE (NYLONE BASE) BLACK BASE'),
      'STAR-BASE-NYLONE-BASE-BLACK-BASE');
check('a name of only punctuation still yields a code',
      importItemCode_('***'), 'RAW-ITEM');
check('trailing space does not reach the code',
      importItemCode_('ALUMINUM HAMDLE '), 'ALUMINUM-HAMDLE');

/* ---------- the plan ---------- */

var SOURCE = [
  { name: 'BLACK NET FABRIC', totalIn: 832, totalOut: 500, current: 332 },
  { name: 'Net fabric',       totalIn: 728, totalOut: 0,   current: 728 },
  { name: '  ',               totalIn: 0,   totalOut: 0,   current: 0   },
  { name: 'Duplex Box Big ',  totalIn: 7828, totalOut: 7828, current: 0 },
  { name: 'FAN BASE BASE',    totalIn: 21,  totalOut: 24,  current: -3  },
  { name: 'net  FABRIC',      totalIn: 1,   totalOut: 0,   current: 1   },
  { name: '802 BLACK BACK',   totalIn: 102, totalOut: 88,  current: 14  }
];

var EXISTING = {
  codes: { '802-BLACK-BACK': true },
  names: { '802 BLACK BACK': true }
};

var plan = importPlanRows_(SOURCE, EXISTING, {});

check('blank row counted', plan.blank, 1);
check('repeat of a name in the same sheet is dropped', plan.duplicate.length, 1);
check('the repeat named', plan.duplicate[0], 'net FABRIC');
check('an item already here is skipped', plan.already.length, 1);
check('the one already here named', plan.already[0], '802 BLACK BACK');
check('negative reported', plan.negative.length, 1);
check('negative named', plan.negative[0].name, 'FAN BASE BASE');
check('negative keeps its real figure', plan.negative[0].current, -3);
check('zero stock counted', plan.zero, 1);
check('four to create', plan.create.length, 4);

/* 332 + 728 + 0 (Duplex) + 0 (negative) */
check('total opening quantity', plan.totalQty, 1060);

var byName = {};
for (var i = 0; i < plan.create.length; i++) byName[plan.create[i].name] = plan.create[i];

check('negative comes in empty', byName['FAN BASE BASE'].opening, 0);
check('zero item still created', !!byName['Duplex Box Big'], true);
check('the untidied name is not what was stored', !!byName['Duplex Box Big '], false);
check('quantity carried over', byName['BLACK NET FABRIC'].opening, 332);
check('type is raw material', byName['Net fabric'].itemType, 'Raw Material');
check('unit defaults to pieces', byName['Net fabric'].uom, 'PCS');
check('rate defaults to nothing', byName['Net fabric'].openingRate, 0);
check('old figures kept for the description', byName['BLACK NET FABRIC'].legacyOut, 500);

/* ---------- codes do not collide ---------- */

var seen = {};
var clash = 0;
for (var j = 0; j < plan.create.length; j++) {
  var c = plan.create[j].code;
  if (seen[c]) clash += 1;
  seen[c] = true;
}
check('no two new items share a code', clash, 0);
check('a code already in use is not reused', !!seen['802-BLACK-BACK'], false);

/* Two different names that normalise to the same code get -2. */
var clashPlan = importPlanRows_([
  { name: 'PU PAD', current: 5 },
  { name: 'Pu/Pad', current: 7 }
], { codes: {}, names: {} }, {});
check('both kept', clashPlan.create.length, 2);
check('first keeps the plain code', clashPlan.create[0].code, 'PU-PAD');
check('second is numbered', clashPlan.create[1].code, 'PU-PAD-2');

/* ---------- options ---------- */

var noZero = importPlanRows_(SOURCE, EXISTING, { includeZero: false });
check('zero stock can be left out', noZero.create.length, 3);
check('leaving zeros out does not change the quantity', noZero.totalQty, 1060);
var noZeroNames = {};
for (var z = 0; z < noZero.create.length; z++) noZeroNames[noZero.create[z].name] = true;
check('the negative one is still created', !!noZeroNames['FAN BASE BASE'], true);
check('the zero one is the one left out', !!noZeroNames['Duplex Box Big'], false);

var rated = importPlanRows_([{ name: 'X', current: 4 }], { codes: {}, names: {} },
                            { openingRate: 12.5, uom: 'MTR', itemType: 'Finished Goods' });
check('rate passes through', rated.create[0].openingRate, 12.5);
check('unit passes through', rated.create[0].uom, 'MTR');
check('type passes through', rated.create[0].itemType, 'Finished Goods');

/* ---------- running it twice changes nothing ---------- */

/* What Item_Master would hold afterwards: what was there, plus what the
   first run put in. */
var afterNames = {};
var afterCodes = {};
for (var n1 in EXISTING.names) afterNames[n1] = true;
for (var c1 in EXISTING.codes) afterCodes[c1] = true;
for (var k = 0; k < plan.create.length; k++) {
  afterNames[importNameKey_(plan.create[k].name)] = true;
  afterCodes[plan.create[k].code] = true;
}
var second = importPlanRows_(SOURCE, { codes: afterCodes, names: afterNames }, {});
check('a second run creates nothing', second.create.length, 0);
check('and reports them all as already here', second.already.length, 5);

/* ---------- summary ---------- */

var text = importPlanSummary_(plan);
check('summary names the count', text.indexOf('Would create: 4') >= 0, true);
check('summary names the negative item', text.indexOf('FAN BASE BASE') >= 0, true);

WScript.Echo(passed + ' passed, ' + failed + ' failed');
WScript.Quit(failed ? 1 : 0);
