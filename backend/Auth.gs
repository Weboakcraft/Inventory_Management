/**
 * Auth.gs — email OTP login, signed session tokens, role permissions.
 *
 * The frontend is served from GitHub Pages, so anyone can open the HTML.
 * Security therefore lives entirely here: every action is checked against the
 * caller's role on the server. Hiding a button in the UI is convenience only,
 * never protection.
 *
 * The OTP is never stored in the sheet. Only a salted hash is kept, so someone
 * who can read the spreadsheet still cannot log in as another user.
 */

/** Signing secret, created once and kept in Script Properties, never in the repo. */
function authSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('AUTH_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('AUTH_SECRET', s);
  }
  return s;
}

function hash_(value) {
  var bytes = Utilities.computeHmacSha256Signature(String(value), authSecret_());
  return Utilities.base64EncodeWebSafe(bytes);
}

/* ---------------- permissions ---------------- */

/**
 * What each role may do.
 *
 * Three permissions are all reading, kept apart on purpose.
 *
 * 'READ' covers every list and every single record. 'REPORT' aggregates:
 * ageing names what each party owes, and profitability shows the margin on
 * every item. 'DOCUMENT' renders a document fit to issue — a tax invoice, a
 * credit note, a receipt.
 *
 * Every role that may read at all holds all three, but they are separate so a
 * future role can be given the records without the aggregates, or the records
 * without the power to print something that looks like issued paperwork.
 *
 * Admin is allowed everything.
 */
var PERMISSIONS = {
  'Admin':              ['*'],
  'Manager':            ['READ', 'PURCHASE', 'SALES', 'RETURN', 'PAYMENT', 'STOCK', 'MASTER', 'REPORT', 'DOCUMENT'],
  'Purchase Operator':  ['READ', 'PURCHASE', 'RETURN', 'MASTER_VENDOR', 'REPORT', 'DOCUMENT'],
  'Sales Operator':     ['READ', 'SALES', 'RETURN', 'MASTER_CUSTOMER', 'REPORT', 'DOCUMENT'],
  'Inventory Operator': ['READ', 'STOCK', 'MASTER_ITEM', 'REPORT', 'DOCUMENT'],
  'Read Only':          ['READ', 'REPORT', 'DOCUMENT']
};

function roleAllows_(role, permission) {
  var list = PERMISSIONS[role] || [];
  return list.indexOf('*') !== -1 || list.indexOf(permission) !== -1;
}

/** Throws unless the session holds this permission. */
function requirePermission_(session, permission) {
  if (!session || !session.email) throw new Error('Please sign in again.');
  if (!roleAllows_(session.role, permission)) {
    throw new Error('Your role (' + session.role + ') is not allowed to do this.');
  }
  return true;
}

/**
 * Throws unless the session holds at least ONE of these permissions.
 *
 * Needed because the same action is open to a broad permission and a narrow
 * one: a Manager edits any master through 'MASTER', while a Purchase Operator
 * reaches only vendors, through 'MASTER_VENDOR'. Both are allowed to save a
 * vendor, so neither permission alone can be the gate.
 */
function requireAnyPermission_(session, permissions) {
  if (!session || !session.email) throw new Error('Please sign in again.');

  var list = permissions || [];
  for (var i = 0; i < list.length; i++) {
    if (roleAllows_(session.role, list[i])) return true;
  }
  throw new Error('Your role (' + session.role + ') is not allowed to do this.');
}

/* ---------------- inventory modules (department access) ---------------- */

/**
 * The two halves of the warehouse, each owned by a department.
 *
 * A ROLE says what KIND of action a person may take: read, buy, sell, adjust.
 * A MODULE says WHICH stock they may take it on. They are deliberately
 * separate, because the Store clerk and the Production clerk do the same
 * things to different goods, and one of them must not see the other's figures.
 *
 * An item belongs to exactly one module, through its Item Type. Everything
 * item-shaped is filtered by that single fact, here on the server: the item
 * master, live stock, the ledger, adjustments, the lines of a purchase, a sale
 * or a return, the documents those produce, and the item reports.
 *
 * Admin holds every module and is never filtered.
 */
var MODULES = {
  RAW: {
    code: 'RAW',
    label: 'Raw Material',
    department: 'Store',
    itemType: 'Raw Material',
    blurb: 'Board, foam, fabric, fittings - everything consumed in making a product.'
  },
  FG: {
    code: 'FG',
    label: 'Finished Goods',
    department: 'Production',
    itemType: 'Finished Goods',
    blurb: 'Manufactured product, counted once it is ready to sell.'
  },
  IMP: {
    code: 'IMP',
    label: 'Imported Finished Goods',
    department: 'Import',
    itemType: 'Imported Finished Goods',
    blurb: 'Ready-made product bought in to sell as it is, never made here.'
  }
};

/** Module codes, in the order a screen should offer them. */
var MODULE_CODES = ['RAW', 'FG', 'IMP'];

/** The Item Type values, in the same order. */
function moduleItemTypes_() {
  return MODULE_CODES.map(function (c) { return MODULES[c].itemType; });
}

function moduleLabel_(code) {
  return (MODULES[code] || {}).label || str(code);
}

/**
 * Which module an Item Type belongs to, or '' when it is not one we know.
 *
 * A blank type falls back to DEFAULT_ITEM_TYPE in Settings, because the
 * catalogue existed before this column did and every item in it was finished
 * goods. An item typed as something else entirely belongs to nobody: only a
 * user holding every module sees it, so that it can be corrected rather than
 * quietly handed to the wrong department.
 */
function itemTypeModule_(itemType) {
  var want = normKey(itemType);
  if (!want) want = normKey(setting('DEFAULT_ITEM_TYPE', MODULES.FG.itemType));

  for (var i = 0; i < MODULE_CODES.length; i++) {
    var m = MODULES[MODULE_CODES[i]];
    if (want === normKey(m.itemType) || want === normKey(m.code)) return m.code;
  }
  return '';
}

/**
 * Reads a Modules cell: a comma separated list.
 *
 * Codes, labels and department names are all accepted, so 'RAW', 'Raw
 * Material' and 'Store' typed straight into the sheet all mean the same thing.
 * Anything unrecognised is dropped rather than guessed at.
 */
function parseModules_(value) {
  var out = [];
  String(value === null || value === undefined ? '' : value)
    .split(/[,;|]/)
    .forEach(function (piece) {
      var t = normKey(piece);
      if (!t) return;
      MODULE_CODES.forEach(function (c) {
        var m = MODULES[c];
        if (t === normKey(c) || t === normKey(m.label) || t === normKey(m.department)) {
          if (out.indexOf(c) === -1) out.push(c);
        }
      });
    });
  return MODULE_CODES.filter(function (c) { return out.indexOf(c) !== -1; });
}

/** Turns a list of codes back into the string the sheet holds. */
function modulesToCell_(codes) {
  return parseModules_((codes || []).join(',')).join(',');
}

/** The modules a user row holds. Admin always holds every one. */
function userModules_(user) {
  if (!user) return [];
  if (str(user['Role']) === 'Admin') return MODULE_CODES.slice();
  return parseModules_(user['Modules']);
}

/** The modules on this session, read once per request. */
function sessionModules_(session) {
  if (!session) return [];
  if (session.modules) return session.modules;
  var user = dbFindBy('User_Master', 'Email', str(session.email).toLowerCase());
  session.modules = userModules_(user);
  return session.modules;
}

function sessionHasModule_(session, code) {
  return sessionModules_(session).indexOf(code) !== -1;
}

/** True when this session may see every item there is. */
function sessionHasAllModules_(session) {
  var mine = sessionModules_(session);
  for (var i = 0; i < MODULE_CODES.length; i++) {
    if (mine.indexOf(MODULE_CODES[i]) === -1) return false;
  }
  return true;
}

function sessionModuleLabels_(session) {
  return sessionModules_(session).map(moduleLabel_);
}

/** The Item Type values this session may file an item under. */
function sessionItemTypes_(session) {
  return sessionModules_(session).map(function (c) { return MODULES[c].itemType; });
}

/** One sentence, so every module refusal reads the same way. */
function moduleDenied_(session, what) {
  var mine = sessionModuleLabels_(session);
  if (!mine.length) {
    return 'No inventory module has been granted to your account yet, so ' + what +
           ' is not open to you. Ask an administrator to grant it.';
  }
  return what + ' is not open to you. Your access covers ' + mine.join(' and ') + ' only.';
}

/** Throws unless the session holds this module. */
function requireModule_(session, code) {
  if (!session || !session.email) throw new Error('Please sign in again.');
  if (!sessionHasModule_(session, code)) {
    throw new Error(moduleDenied_(session, moduleLabel_(code)));
  }
  return true;
}

/**
 * Throws unless this item is inside the session's modules.
 *
 * Takes the Item_Master row, not just an id, so the message can name the item
 * and the department it actually belongs to.
 */
function requireItemModule_(session, item) {
  var code = itemTypeModule_(item && item['Item Type']);
  var name = str((item && (item['Item Name'] || item['Item ID'])) || 'That item');

  if (!code) {
    if (sessionHasAllModules_(session)) return true;
    throw new Error(
      name + ' has no item type set, so it belongs to no department yet. ' +
      'An administrator must set it to ' + moduleItemTypes_().join(' or ') + '.'
    );
  }
  if (!sessionHasModule_(session, code)) {
    throw new Error(name + ' is ' + moduleLabel_(code) + ' stock. ' +
                    moduleDenied_(session, moduleLabel_(code)));
  }
  return true;
}

/**
 * Which items this session may see.
 *
 * null means all of them, so the ordinary case costs nothing. Otherwise an
 * { itemId: true } map, built from Item_Master once.
 */
function allowedItemIds_(session) {
  if (sessionHasAllModules_(session)) return null;
  var mine = sessionModules_(session);
  var map = {};
  dbRead('Item_Master').forEach(function (r) {
    var code = itemTypeModule_(r['Item Type']);
    if (code && mine.indexOf(code) !== -1) map[str(r['Item ID'])] = true;
  });
  return map;
}

/** Keeps only the rows whose item this session may see. */
function filterRowsByItem_(session, rows, field) {
  var allowed = allowedItemIds_(session);
  if (!allowed) return rows;
  var key = field || 'Item ID';
  return rows.filter(function (r) { return !!allowed[str(r[key])]; });
}

/**
 * Which documents in a detail tab this session may see.
 *
 * A document is visible only when EVERY one of its lines is an item the
 * session may see. Dropping the other department's lines would misstate the
 * invoice totals, and keeping them would leak that department's goods, so a
 * mixed document belongs to whoever can see both halves. A department user
 * cannot create one, because every line is checked on the way in.
 *
 * null means everything is visible.
 */
function allowedDocIds_(session, detailTab, linkField) {
  var allowed = allowedItemIds_(session);
  if (!allowed) return null;

  var whole = {};
  dbRead(detailTab).forEach(function (d) {
    var docId = str(d[linkField]);
    if (!docId) return;
    var lineOk = !!allowed[str(d['Item ID'])];
    whole[docId] = whole[docId] === undefined ? lineOk : (whole[docId] && lineOk);
  });

  var out = {};
  Object.keys(whole).forEach(function (id) { if (whole[id]) out[id] = true; });
  return out;
}

/**
 * Throws unless every line of this document is visible to the session.
 * Used by the single-document reads, where filtering a list is not enough.
 */
function requireDocModule_(session, detailTab, linkField, docId, label) {
  var allowed = allowedItemIds_(session);
  if (!allowed) return true;

  var lines = dbFilter(detailTab, function (r) { return str(r[linkField]) === str(docId); });
  for (var i = 0; i < lines.length; i++) {
    if (!allowed[str(lines[i]['Item ID'])]) {
      throw new Error(
        (label || 'That document') + ' ' + str(docId) + ' includes stock outside your access. ' +
        moduleDenied_(session, 'It')
      );
    }
  }
  return true;
}

/**
 * Throws unless the session holds every module.
 *
 * The company-wide money reports - the period summary, GST and ageing - are
 * not item-shaped: they are turnover and tax for the whole business. There is
 * no honest way to show a department's slice of them, so a user limited to one
 * module is refused rather than shown a figure that is neither.
 */
function requireAllModules_(session, what) {
  if (sessionHasAllModules_(session)) return true;
  throw new Error(
    what + ' covers the whole company, not one department, so it is not open to you. ' +
    'Your access covers ' + (sessionModuleLabels_(session).join(' and ') || 'no module') + '.'
  );
}

/* ---------------- step 1: request an OTP ---------------- */

/**
 * Emails a sign-in code to a registered, active user. The length comes from
 * OTP_DIGITS in Settings and is returned to the caller, so the login screen
 * always draws the right number of boxes.
 *
 * The reply is deliberately identical whether or not the address is
 * registered, so this endpoint cannot be used to discover who has an account.
 */
function authRequestOtp(payload) {
  var email = str(payload.email).toLowerCase();
  if (!isEmail_(email)) throw new Error('Please enter a valid email address.');

  // `digits` is the same for everybody, so telling the client how many boxes
  // to draw reveals nothing about whether this address has an account.
  var generic = {
    sent: true,
    digits: otpDigits_(),
    message: 'If that address is registered, a code is on its way.'
  };

  var user = dbFindBy('User_Master', 'Email', email);
  if (!user || normKey(user['Status']) !== 'active') {
    return generic;
  }

  var code = randomDigits_(otpDigits_());
  var minutes = num(setting('OTP_VALIDITY_MINUTES', 10)) || 10;
  var expiry = new Date(Date.now() + minutes * 60000);

  dbInsert('OTP_Log', {
    'OTP ID':       randomId('OTP'),
    'Email':        email,
    'OTP Hash':     hash_(email + '|' + code),
    'Expiry':       Utilities.formatDate(expiry, TZ, 'yyyy-MM-dd HH:mm:ss'),
    'Used':         'FALSE',
    'Attempts':     0,
    'Requested At': nowStamp_(),
    'User Agent':   str(payload.userAgent).substring(0, 300)
  });

  var company = setting('COMPANY_NAME', 'Oakcraft');
  MailApp.sendEmail({
    to: email,
    subject: company + ' IMS — your sign-in code is ' + code,
    htmlBody:
      '<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:460px">' +
      '<h2 style="color:#07152f;margin:0 0 4px">' + company + ' — Inventory Management</h2>' +
      '<p style="color:#667085;margin:0 0 20px">Sign-in code</p>' +
      '<div style="font-size:34px;letter-spacing:10px;font-weight:700;color:#155eef;' +
      'background:#f6f9fe;border:1px solid #d5dde8;border-radius:10px;padding:18px;text-align:center">' +
      code + '</div>' +
      '<p style="color:#667085;font-size:13px;margin-top:20px">' +
      'This code expires in ' + minutes + ' minutes. If you did not ask for it, you can ignore this email.' +
      '</p></div>'
  });

  audit(email, 'OTP_REQUESTED', 'Auth', email, null, null, 'api');
  return generic;
}

/**
 * How many digits a sign-in code has. Clamped to 4-8.
 *
 * A 4 digit code is 10,000 possibilities against a 6 digit code's 1,000,000.
 * What keeps that safe is not the length: it is OTP_MAX_ATTEMPTS, which burns
 * the code after a handful of wrong tries, and OTP_VALIDITY_MINUTES. Lower
 * either of those guards and the shorter code stops being reasonable.
 */
function otpDigits_() {
  var n = Math.round(num(setting('OTP_DIGITS', 4))) || 4;
  return Math.min(8, Math.max(4, n));
}

/* ---------------- step 2: verify and issue a session ---------------- */

function authVerifyOtp(payload) {
  var email = str(payload.email).toLowerCase();
  var code  = str(payload.otp);
  if (!isEmail_(email) || !code) throw new Error('Email and code are both required.');

  var user = dbFindBy('User_Master', 'Email', email);
  if (!user || normKey(user['Status']) !== 'active') {
    throw new Error('That code is not valid.');
  }

  var maxAttempts = num(setting('OTP_MAX_ATTEMPTS', 5)) || 5;
  var wanted = hash_(email + '|' + code);
  var now = new Date();

  // Newest unused code for this address.
  var candidates = dbFilter('OTP_Log', function (r) {
    return normKey(r['Email']) === email && String(r['Used']).toUpperCase() !== 'TRUE';
  }).sort(function (a, b) {
    return String(b['Requested At']).localeCompare(String(a['Requested At']));
  });

  if (!candidates.length) throw new Error('That code is not valid. Please request a new one.');
  var entry = candidates[0];

  if (num(entry['Attempts']) >= maxAttempts) {
    dbUpdate('OTP_Log', entry['OTP ID'], { 'Used': 'TRUE' });
    throw new Error('Too many wrong attempts. Please request a new code.');
  }

  var expiry = toDateTime_(entry['Expiry']);
  if (!expiry || expiry.getTime() < now.getTime()) {
    dbUpdate('OTP_Log', entry['OTP ID'], { 'Used': 'TRUE' });
    throw new Error('That code has expired. Please request a new one.');
  }

  if (str(entry['OTP Hash']) !== wanted) {
    dbUpdate('OTP_Log', entry['OTP ID'], { 'Attempts': num(entry['Attempts']) + 1 });
    audit(email, 'OTP_FAILED', 'Auth', email, null, null, 'api');
    throw new Error('That code is not valid.');
  }

  dbUpdate('OTP_Log', entry['OTP ID'], { 'Used': 'TRUE' });

  var token = issueToken_(user);
  audit(email, 'LOGIN', 'Auth', user['User ID'], null, null, 'api');

  return {
    token: token,
    user: publicUser_(user)
  };
}

/* ---------------- tokens ---------------- */

/**
 * A compact signed token: payload.signature, base64url encoded.
 * It carries the email, role and expiry, so a session can be checked without
 * reading the sheet on every single request.
 */
function issueToken_(user) {
  var hours = num(setting('SESSION_HOURS', 48)) || 48;
  var body = {
    e: str(user['Email']).toLowerCase(),
    u: str(user['User ID']),
    n: str(user['Name']),
    r: str(user['Role']),
    x: Date.now() + hours * 3600000
  };
  var encoded = Utilities.base64EncodeWebSafe(JSON.stringify(body));
  return encoded + '.' + hash_(encoded);
}

/** Returns the session for a token, or null. Never throws on a bad token. */
function readToken(token) {
  try {
    var parts = String(token || '').split('.');
    if (parts.length !== 2) return null;
    if (hash_(parts[0]) !== parts[1]) return null;          // tampered

    var body = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
    if (!body || !body.e || num(body.x) < Date.now()) return null;   // expired

    return { email: body.e, userId: body.u, name: body.n, role: body.r, expiresAt: body.x };
  } catch (e) {
    return null;
  }
}

/**
 * Re-checks the session against User_Master, so a user who is deactivated or
 * whose role is changed loses access without having to wait for the token to
 * expire.
 */
function sessionFromToken(token) {
  var s = readToken(token);
  if (!s) return null;

  var user = dbFindBy('User_Master', 'Email', s.email);
  if (!user || normKey(user['Status']) !== 'active') return null;

  s.role = str(user['Role']);      // live role wins over the one in the token
  s.name = str(user['Name']);
  s.userId = str(user['User ID']);
  // Read live too, so revoking a module takes effect on the next request
  // instead of when the token happens to expire.
  s.modules = userModules_(user);
  return s;
}

function publicUser_(user) {
  var modules = userModules_(user);
  return {
    userId: str(user['User ID']),
    name:   str(user['Name']),
    email:  str(user['Email']),
    role:   str(user['Role']),
    permissions: PERMISSIONS[str(user['Role'])] || [],
    /* Which stock this person may work on. The screens use it to hide what
       they cannot reach; the server refuses it regardless. */
    modules: modules,
    moduleLabels: modules.map(moduleLabel_),
    allModules: modules.length === MODULE_CODES.length
  };
}

/** Current session details, used by the app on load. */
function authMe(payload, session) {
  if (!session) throw new Error('Not signed in.');
  var user = dbFindBy('User_Master', 'Email', session.email);
  if (!user) throw new Error('Not signed in.');
  return publicUser_(user);
}

function authLogout(payload, session) {
  if (session) audit(session.email, 'LOGOUT', 'Auth', session.userId, null, null, 'api');
  return { ok: true };
}
