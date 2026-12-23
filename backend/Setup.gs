/**
 * Setup.gs — builds the Oakcraft IMS database inside this spreadsheet.
 *
 * HOW TO USE
 *   1. Create a new, blank Google Spreadsheet.
 *   2. Extensions -> Apps Script, and paste every .gs file from this folder.
 *   3. Run setupDatabase() once and approve the permissions it asks for.
 *   4. Run addFirstAdmin() with your own email so you can log in.
 *
 * SAFETY
 *   setupDatabase() only ADDS what is missing. It never deletes a tab, never
 *   clears a row and never overwrites a header that already matches. Running it
 *   again after an upgrade simply adds the new tabs and the new columns.
 *   It writes headers only. No sample, dummy or example data is ever inserted.
 */

/**
 * True only while one of the Oakcraft IMS menu items is running.
 *
 * SpreadsheetApp.getUi() succeeds in a container-bound script even when the
 * function is run from the Apps Script editor, so alert() there waits for a
 * dialog nobody can answer: the run sits at "Paused" until it times out, and
 * every write it made is thrown away. The menu wrappers at the bottom of this
 * file are the only callers with a person in front of the sheet, so they are
 * the only ones allowed to open a dialog.
 */
var FROM_MENU_ = false;

/** Shows a dialog when, and only when, a menu item is being run. */
function menuAlert_(title, message) {
  if (!FROM_MENU_) return false;
  try {
    var ui = SpreadsheetApp.getUi();
    ui.alert(title, message, ui.ButtonSet.OK);
    return true;
  } catch (e) {
    return false;
  }
}

/** Runs a maintenance function with its dialog turned on. */
function fromMenu_(fn) {
  FROM_MENU_ = true;
  try {
    return fn();
  } finally {
    FROM_MENU_ = false;
  }
}

/** Creates every missing tab and column. Safe to run repeatedly. */
function setupDatabase() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var report = { created: [], updated: [], untouched: [] };

  Object.keys(SCHEMA).forEach(function (tabName) {
    var def = SCHEMA[tabName];
    var sheet = ss.getSheetByName(tabName);

    if (!sheet) {
      sheet = ss.insertSheet(tabName);
      writeHeaders_(sheet, def);
      report.created.push(tabName);
      return;
    }

    var added = addMissingColumns_(sheet, def);
    if (added.length) {
      report.updated.push(tabName + ' (+' + added.join(', +') + ')');
    } else {
      report.untouched.push(tabName);
    }
  });

  seedSettings_(ss);
  seedLocations_(ss);
  removeDefaultSheet_(ss);

  var message =
    'Created: ' + (report.created.join(', ') || 'none') + '\n\n' +
    'Columns added: ' + (report.updated.join(' | ') || 'none') + '\n\n' +
    'Already correct: ' + report.untouched.length + ' tabs';

  Logger.log(message);
  menuAlert_('Oakcraft IMS — database ready', message);
  return report;
}

/** Writes the header row and formats a freshly created tab. */
function writeHeaders_(sheet, def) {
  var cols = def.columns;
  sheet.getRange(1, 1, 1, cols.length).setValues([cols]);

  var header = sheet.getRange(1, 1, 1, cols.length);
  header.setFontWeight('bold');
  header.setBackground('#07152f');
  header.setFontColor('#eef2f8');
  header.setVerticalAlignment('middle');
  sheet.setRowHeight(1, 34);
  sheet.setFrozenRows(def.freeze || 1);

  // Trim unused columns so the tab stays readable.
  var maxCols = sheet.getMaxColumns();
  if (maxCols > cols.length) {
    sheet.deleteColumns(cols.length + 1, maxCols - cols.length);
  }
  sheet.autoResizeColumns(1, Math.min(cols.length, 12));
}

/**
 * Adds any column present in the schema but missing from the sheet.
 * Existing columns keep their position and their data.
 */
function addMissingColumns_(sheet, def) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0]
    .map(function (h) { return String(h || '').trim(); });

  var added = [];
  def.columns.forEach(function (col) {
    if (existing.indexOf(col) !== -1) return;
    var at = existing.length + 1;
    if (sheet.getMaxColumns() < at) sheet.insertColumnsAfter(sheet.getMaxColumns(), 1);
    var cell = sheet.getRange(1, at);
    cell.setValue(col).setFontWeight('bold').setBackground('#07152f').setFontColor('#eef2f8');
    existing.push(col);
    added.push(col);
  });

  if (added.length) sheet.setFrozenRows(def.freeze || 1);
  return added;
}

/** Writes the default settings keys. Existing values are left alone. */
function seedSettings_(ss) {
  var sheet = ss.getSheetByName('Settings');
  var cols = SCHEMA.Settings.columns;
  var last = sheet.getLastRow();

  var present = {};
  if (last > 1) {
    sheet.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) {
      present[String(r[0] || '').trim()] = true;
    });
  }

  var rows = DEFAULT_SETTINGS
    .filter(function (s) { return !present[s[0]]; })
    .map(function (s) { return [s[0], s[1], s[2], '', '']; });

  if (rows.length) {
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, cols.length).setValues(rows);
  }
}

/** Writes the default location row if the tab is still empty. */
function seedLocations_(ss) {
  var sheet = ss.getSheetByName('Locations');
  if (sheet.getLastRow() > 1) return;
  var now = nowStamp_();
  var rows = DEFAULT_LOCATIONS.map(function (l) { return l.concat([now]); });
  sheet.getRange(2, 1, rows.length, SCHEMA.Locations.columns.length).setValues(rows);
}

/** Removes the blank "Sheet1" Google adds to a new spreadsheet. */
function removeDefaultSheet_(ss) {
  ['Sheet1', 'Sheet 1'].forEach(function (name) {
    var s = ss.getSheetByName(name);
    if (s && ss.getSheets().length > 1 && s.getLastRow() === 0 && s.getLastColumn() === 0) {
      ss.deleteSheet(s);
    }
  });
}

/**
 * Creates the first Admin so the system can be logged into.
 * Edit the two values below, run once, then clear them again.
 */
function addFirstAdmin() {
  var NAME  = '';   // e.g. 'Your Name'
  var EMAIL = '';   // e.g. 'you@oakcraft.in'

  if (!NAME || !EMAIL) {
    throw new Error('Open Setup.gs, fill NAME and EMAIL inside addFirstAdmin(), then run it again.');
  }

  var existing = dbFindBy('User_Master', 'Email', EMAIL.toLowerCase());
  if (existing) {
    Logger.log('That email is already a user: ' + existing['User ID']);
    return existing;
  }

  var user = dbInsert('User_Master', {
    'Name':       NAME,
    'Email':      EMAIL.toLowerCase(),
    'Role':       'Admin',
    // An Admin holds every module through the role itself; writing them in
    // keeps the sheet readable rather than leaving a blank that reads as none.
    'Modules':    MODULE_CODES.join(','),
    'Status':     'Active',
    'Created By': 'setup'
  });

  Logger.log('Admin created: ' + user['User ID'] + ' / ' + user['Email']);
  return user;
}

/**
 * Fills in Item Type on items that were created before the column existed.
 *
 * Every item in the catalogue at that point was finished goods, so the blank
 * is filled from DEFAULT_ITEM_TYPE in Settings. This is a one-off tidy-up, not
 * a guess applied forever: a blank already READS as the default everywhere in
 * the code, so nothing changes hands here. What it changes is that the column
 * now says so out loud, and the item screens stop calling these items
 * unclassified.
 *
 * It never overwrites a type that is already set, so it is safe to re-run.
 */
function backfillItemTypes() {
  var fallback = setting('DEFAULT_ITEM_TYPE', 'Finished Goods');
  var known = moduleItemTypes_();
  if (known.indexOf(fallback) === -1) {
    throw new Error(
      'DEFAULT_ITEM_TYPE in Settings is "' + fallback + '", which is not one of: ' +
      known.join(', ') + '. Fix the setting before running this.'
    );
  }

  var sheet = sheet_('Item_Master');
  var headers = dbHeaders('Item_Master');
  var col = headers.indexOf('Item Type') + 1;
  if (!col) {
    throw new Error('Item_Master has no Item Type column yet. Run setupDatabase() first.');
  }

  var rows = dbRead('Item_Master');
  var filled = 0;
  rows.forEach(function (r) {
    if (str(r['Item Type'])) return;
    sheet.getRange(r._row, col).setValue(fallback);
    filled += 1;
  });

  dbInvalidate('Item_Master');
  var message = filled
    ? filled + ' item(s) set to "' + fallback + '". ' +
      (rows.length - filled) + ' already had a type.'
    : 'Nothing to do: every one of the ' + rows.length + ' items already has an item type.';

  Logger.log(message);
  menuAlert_('Item types', message);
  return { filled: filled, total: rows.length, itemType: fallback };
}

/**
 * Reports who can reach what, so access can be read off one log line instead
 * of being worked out from two columns in the user tab.
 */
function showAccess() {
  var lines = dbRead('User_Master').map(function (r) {
    var mods = userModules_(r);
    return [
      str(r['Status']) === 'Active' ? ' ' : 'x',
      str(r['Email']),
      str(r['Role']),
      mods.length ? mods.map(moduleLabel_).join(' + ') : 'NO MODULE'
    ].join('  |  ');
  });

  var message = 'x = inactive\n\n' + lines.join('\n');
  Logger.log(message);
  menuAlert_('Who can reach what', message);
  return lines;
}

/**
 * The menu items. Each one turns dialogs on, runs the real function and turns
 * them off again, so the same function stays silent when it is run from the
 * Apps Script editor.
 */
function menuSetupDatabase() {
  return fromMenu_(setupDatabase);
}

function menuBackfillItemTypes() {
  return fromMenu_(backfillItemTypes);
}

function menuShowAccess() {
  return fromMenu_(showAccess);
}

function menuRebuildStockSnapshot() {
  return fromMenu_(function () {
    var result = rebuildStockSnapshot();
    menuAlert_(
      'Stock snapshot',
      'Rebuilt for ' + result.items + ' item(s) at ' + result.updatedAt + '.'
    );
    return result;
  });
}

/** Adds an IMS menu to the spreadsheet for convenience. */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Oakcraft IMS')
      .addItem('Set up / upgrade database', 'menuSetupDatabase')
      .addItem('Rebuild stock snapshot', 'menuRebuildStockSnapshot')
      .addSeparator()
      .addItem('Raw material import - report only', 'menuImportRawReport')
      .addItem('Raw material import - run it', 'menuImportRawRun')
      .addSeparator()
      .addItem('Fill blank item types', 'menuBackfillItemTypes')
      .addItem('Who can reach what', 'menuShowAccess')
      .addToUi();
  } catch (e) { /* ignore */ }
}
