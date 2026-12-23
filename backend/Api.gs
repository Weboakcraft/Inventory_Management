/**
 * Api.gs — the single HTTP entry point.
 *
 * The frontend calls this Web App with a JSON body:
 *   { action: 'items.list', token: '…', payload: { … } }
 *
 * Writes are sent as POST with Content-Type text/plain, which avoids the CORS
 * preflight that Apps Script cannot answer.
 *
 * Every reply has the same shape:
 *   success -> { ok: true,  data: … }
 *   failure -> { ok: false, error: 'readable message', code: 'ERROR' }
 */

/** Actions callable without a session. */
var PUBLIC_ACTIONS = ['ping', 'auth.requestOtp', 'auth.verifyOtp'];

/**
 * action -> { fn, perm }
 * perm is the permission the caller's role must hold. Omit for public actions.
 */
var ROUTES = {
  'ping':             { fn: function () { return apiPing_(); } },
  'auth.requestOtp':  { fn: authRequestOtp },
  'auth.verifyOtp':   { fn: authVerifyOtp },
  'auth.me':          { fn: authMe,     perm: 'READ' },
  'auth.logout':      { fn: authLogout, perm: 'READ' },
  'meta.bootstrap':   { fn: apiBootstrap_, perm: 'READ' },

  /* M1 — masters. Reading is open to any signed-in role; writing is checked
     inside the function against that master's own permissions, because a
     Purchase Operator may edit vendors but not items. */
  'masters.list':      { fn: mastersList,      perm: 'READ' },
  'masters.get':       { fn: mastersGet,       perm: 'READ' },
  'masters.options':   { fn: mastersOptions,   perm: 'READ' },
  'masters.save':      { fn: mastersSave,      perm: 'READ' },
  'masters.setStatus': { fn: mastersSetStatus, perm: 'READ' },

  /* M2 — purchase. Reading is open to any signed-in role; writing needs
     PURCHASE, which the function checks again itself so the permission cannot
     be lost by a change to this table alone. */
  'purchase.list':    { fn: purchaseList,    perm: 'READ' },
  'purchase.get':     { fn: purchaseGet,     perm: 'READ' },
  'purchase.options': { fn: purchaseOptions, perm: 'READ' },
  'purchase.save':    { fn: purchaseSave,    perm: 'PURCHASE' },
  'purchase.cancel':  { fn: purchaseCancel,  perm: 'PURCHASE' },

  /* M3 — sales. Reading is open to any signed-in role; entering and
     cancelling need SALES, which the function checks again itself. */
  'sales.list':    { fn: salesList,    perm: 'READ' },
  'sales.get':     { fn: salesGet,     perm: 'READ' },
  'sales.options': { fn: salesOptions, perm: 'READ' },
  'sales.save':    { fn: salesSave,    perm: 'SALES' },
  'sales.cancel':  { fn: salesCancel,  perm: 'SALES' },

  /* M4 — returns. Reading is open to any signed-in role; recording and
     cancelling need RETURN, which the functions check again themselves. */
  'returns.list':        { fn: returnsList,           perm: 'READ' },
  'returns.get':         { fn: returnGet,             perm: 'READ' },
  'returns.originals':   { fn: returnSearchOriginals, perm: 'READ' },
  'returns.original':    { fn: returnGetOriginal,     perm: 'READ' },
  'returns.save':        { fn: returnSave,            perm: 'RETURN' },
  'returns.cancel':      { fn: returnCancel,          perm: 'RETURN' },

  /* M6 — payments and receipts. `kind` is PAYMENT or RECEIPT. Reading is open
     to any signed-in role; recording and cancelling need PAYMENT. */
  'payments.list':        { fn: paymentsList,       perm: 'READ' },
  'payments.get':         { fn: paymentGet,         perm: 'READ' },
  'payments.options':     { fn: paymentOptions,     perm: 'READ' },
  'payments.outstanding': { fn: paymentOutstanding, perm: 'READ' },
  'payments.save':        { fn: paymentSave,        perm: 'PAYMENT' },
  'payments.cancel':      { fn: paymentCancel,      perm: 'PAYMENT' },

  /* M5 — stock. Reading is open to any signed-in role. Adjusting stock, and
     rebuilding the snapshot, need STOCK. */
  'stock.live':        { fn: stockLive,           perm: 'READ' },
  'stock.item':        { fn: stockItem,           perm: 'READ' },
  'stock.ledger':      { fn: stockLedgerList,     perm: 'READ' },
  'stock.adjustments': { fn: stockAdjustmentList, perm: 'READ' },
  'stock.options':     { fn: stockOptions,        perm: 'READ' },
  'stock.adjust':      { fn: stockAdjust,         perm: 'STOCK' },
  'stock.rebuild':     { fn: stockRebuild,        perm: 'STOCK' },

  /* M7 — reports. Every one is derived on request and writes nothing, apart
     from the export, which records that it happened. REPORT is the permission
     for all of them, and every role that may read at all holds it. */
  'reports.options':        { fn: reportOptions,        perm: 'REPORT' },
  'reports.summary':        { fn: reportSummary,        perm: 'REPORT' },
  'reports.gst':            { fn: reportGst,            perm: 'REPORT' },
  'reports.ageing':         { fn: reportAgeing,         perm: 'REPORT' },
  'reports.stockValuation': { fn: reportStockValuation, perm: 'REPORT' },
  'reports.itemMovement':   { fn: reportItemMovement,   perm: 'REPORT' },
  'reports.profitability':  { fn: reportProfitability,  perm: 'REPORT' },
  'reports.export':         { fn: reportExport,         perm: 'REPORT' },

  /* M8 — documents. Every one is read and rendered on request; nothing about
     the transaction is changed. DOCUMENT is the permission, and every role that
     may read at all holds it, because printing an invoice is reading it. The
     only row these write is the audit line recording that it was printed. */
  'documents.options': { fn: documentOptions, perm: 'DOCUMENT' },
  'documents.list':    { fn: documentList,    perm: 'DOCUMENT' },
  'documents.get':     { fn: documentGet,     perm: 'DOCUMENT' },

  /* M9 — users and access. 'USER' is held by no role but Admin, which is the
     whole gate: an operator cannot read the user list, let alone grant
     themselves a module. Every one of these functions checks again what it is
     about to do, so the permission cannot be lost by a change to this table
     alone. */
  'users.options':    { fn: usersOptions,    perm: 'USER' },
  'users.list':       { fn: usersList,       perm: 'USER' },
  'users.get':        { fn: usersGet,        perm: 'USER' },
  'users.save':       { fn: usersSave,       perm: 'USER' },
  'users.setStatus':  { fn: usersSetStatus,  perm: 'USER' },
  'users.setModules': { fn: usersSetModules, perm: 'USER' }
};

function doGet(e) {
  // Browsers hitting the URL directly, and uptime checks, land here.
  return jsonOut(apiPing_withEnvelope_());
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return jsonOut(fail('Request body was not valid JSON.', 'BAD_REQUEST'));
  }
  return jsonOut(handleAction_(body));
}

/** Routes one request. Never throws; always returns the envelope. */
function handleAction_(body) {
  var action = str(body.action);
  var payload = body.payload || {};
  var startedAt = Date.now();

  try {
    if (!action) return fail('No action was given.', 'BAD_REQUEST');

    var route = ROUTES[action];
    if (!route) return fail('Unknown action: ' + action, 'UNKNOWN_ACTION');

    var session = null;
    if (PUBLIC_ACTIONS.indexOf(action) === -1) {
      session = sessionFromToken(body.token);
      if (!session) return fail('Your session has ended. Please sign in again.', 'UNAUTHENTICATED');
      if (route.perm) requirePermission_(session, route.perm);
    }

    var data = route.fn(payload, session);
    return ok(data);

  } catch (err) {
    // The user sees a readable sentence; the full trace stays in the log.
    Logger.log('[' + action + '] ' + (err && err.stack ? err.stack : err));
    return fail((err && err.message) || 'Something went wrong.', 'ERROR');
  } finally {
    if (Date.now() - startedAt > 20000) {
      Logger.log('SLOW action ' + action + ': ' + (Date.now() - startedAt) + 'ms');
    }
  }
}

/* ---------------- basic actions ---------------- */

/** Health check. Confirms the script is deployed and bound to a database. */
function apiPing_() {
  var tabs = Object.keys(SCHEMA);
  var present = ss_().getSheets().map(function (s) { return s.getName(); });
  var missing = tabs.filter(function (t) { return present.indexOf(t) === -1; });

  return {
    service: 'Oakcraft IMS API',
    version: API_VERSION,
    serverTime: nowStamp_(),
    financialYear: currentFinancialYear(),
    database: {
      spreadsheetId: ss_().getId(),
      tabsExpected: tabs.length,
      tabsMissing: missing,
      ready: missing.length === 0
    }
  };
}

function apiPing_withEnvelope_() {
  try {
    return ok(apiPing_());
  } catch (err) {
    return fail((err && err.message) || 'Not configured.', 'NOT_READY');
  }
}

/**
 * Everything the app needs on load: who you are, your company, your lists.
 * One call instead of six.
 */
function apiBootstrap_(payload, session) {
  var user = dbFindBy('User_Master', 'Email', session.email);

  return {
    apiVersion: API_VERSION,
    user: publicUser_(user),
    company: {
      name:      setting('COMPANY_NAME', 'Oakcraft Furniture'),
      address:   setting('COMPANY_ADDRESS', ''),
      gstin:     setting('COMPANY_GSTIN', ''),
      state:     setting('COMPANY_STATE', ''),
      stateCode: setting('COMPANY_STATE_CODE', '')
    },
    config: {
      financialYear:      setting('FINANCIAL_YEAR', currentFinancialYear()),
      valuationMethod:    setting('VALUATION_METHOD', 'WEIGHTED_AVERAGE'),
      allowNegativeStock: settingBool('ALLOW_NEGATIVE_STOCK', 'FALSE'),
      defaultLocation:    setting('DEFAULT_LOCATION', 'MAIN'),
      pageSize:           num(setting('PAGE_SIZE', 50))
    },
    lists: {
      movementTypes: Object.keys(MOVEMENT_TYPES).map(function (k) {
        return { code: k, label: MOVEMENT_TYPES[k].label, direction: MOVEMENT_TYPES[k].direction };
      }),
      roles: ROLES,
      /* The two halves of the warehouse. Sent to every signed-in user, because
         the screens need the labels to say what they are showing; which of
         them a person may actually reach is user.modules, above. */
      modules: MODULE_CODES.map(function (c) {
        return {
          code: c,
          label: MODULES[c].label,
          department: MODULES[c].department,
          itemType: MODULES[c].itemType,
          blurb: MODULES[c].blurb,
          mine: userModules_(user).indexOf(c) !== -1
        };
      }),
      itemTypes: moduleItemTypes_(),
      locations: dbFilter('Locations', function (r) { return normKey(r['Status']) === 'active'; })
        .map(function (r) { return { id: str(r['Location ID']), name: str(r['Location Name']) }; })
    },
    serverTime: nowStamp_()
  };
}
