/**
 * Users.gs — M9: who may sign in, what they may do, and which stock they may do it to.
 *
 * Two separate questions are answered here, and keeping them separate is the
 * whole point of this file:
 *
 *   ROLE    — what KIND of action this person may take (read, buy, sell,
 *             adjust stock, record money). Resolved in Auth.gs against
 *             PERMISSIONS.
 *   MODULES — WHICH stock those actions may touch: Raw Material, Finished
 *             Goods, or both. Resolved in Auth.gs against MODULES.
 *
 * A Store clerk and a Production clerk hold the same role and different
 * modules. An Admin holds every module and is never filtered.
 *
 * Only an Admin reaches anything in this file: every route is registered with
 * the 'USER' permission, which no role but Admin holds.
 *
 * Three things this file will not do:
 *
 *   1. Delete a user. A user is deactivated. Deleting the row would orphan the
 *      Created By and Modified By stamps on everything they ever entered.
 *
 *   2. Let an administrator lock the company out. The last active Admin cannot
 *      be deactivated or demoted, and nobody can change their own role, status
 *      or email — that is for another Admin to do, which is what stops a
 *      mistaken click from ending with nobody able to sign in.
 *
 *   3. Touch a password. There is no password: sign-in is an emailed code, so
 *      creating a user grants nothing until they ask for a code at that
 *      address and read it.
 */

/** The columns a user record may carry through the API. Nothing else. */
var USER_FIELDS = ['Name', 'Email', 'Role', 'Modules', 'Phone', 'Status'];

var USER_STATUSES = ['Active', 'Inactive'];

/* ---------------- reading ---------------- */

/** One row as the screen sees it. The OTP hash lives in another tab entirely. */
function userPublic_(row) {
  var modules = userModules_(row);
  var role = str(row['Role']);

  return {
    id:       str(row['User ID']),
    name:     str(row['Name']),
    email:    str(row['Email']),
    role:     role,
    phone:    str(row['Phone']),
    status:   str(row['Status']) || 'Active',
    /* What the Modules cell actually holds, and what it resolves to. They
       differ for an Admin, who holds everything whatever the cell says. */
    modules:      modules,
    moduleLabels: modules.map(moduleLabel_),
    modulesStored: parseModules_(row['Modules']),
    allModules:   modules.length === MODULE_CODES.length,
    isAdmin:      role === 'Admin',
    permissions:  PERMISSIONS[role] || [],
    createdAt:  str(row['Created At']),
    createdBy:  str(row['Created By']),
    modifiedAt: str(row['Modified At']),
    modifiedBy: str(row['Modified By'])
  };
}

/** Every user, newest first, with the search and status filters applied. */
function usersList(payload, session) {
  var p = payload || {};
  var search = normKey(p.search);
  var status = normKey(p.status);
  var wantModule = str(p.module);
  var wantRole = str(p.role);

  var rows = dbRead('User_Master').filter(function (r) {
    if (status && status !== 'all' && normKey(r['Status']) !== status) return false;
    if (wantRole && wantRole !== 'all' && str(r['Role']) !== wantRole) return false;
    if (wantModule && wantModule !== 'all' && userModules_(r).indexOf(wantModule) === -1) return false;
    if (!search) return true;
    return normKey(r['Name']).indexOf(search) !== -1 ||
           normKey(r['Email']).indexOf(search) !== -1 ||
           normKey(r['Role']).indexOf(search) !== -1 ||
           normKey(r['Phone']).indexOf(search) !== -1;
  });

  rows.sort(function (a, b) {
    return String(b['Created At']).localeCompare(String(a['Created At']));
  });

  var page = paginate(rows, p.page, p.pageSize);
  page.rows = page.rows.map(userPublic_);

  var all = dbRead('User_Master');
  var byModule = {};
  MODULE_CODES.forEach(function (c) {
    byModule[c] = all.filter(function (r) {
      return normKey(r['Status']) === 'active' && userModules_(r).indexOf(c) !== -1;
    }).length;
  });

  page.counts = {
    all:      all.length,
    active:   all.filter(function (r) { return normKey(r['Status']) === 'active'; }).length,
    inactive: all.filter(function (r) { return normKey(r['Status']) === 'inactive'; }).length,
    admins:   activeAdmins_().length,
    /* Users who can sign in but have been granted no module: they see no
       stock at all, which is worth showing rather than leaving to be
       discovered by the person it happens to. */
    noModule: all.filter(function (r) {
      return normKey(r['Status']) === 'active' && userModules_(r).length === 0;
    }).length,
    byModule: byModule
  };
  return page;
}

function usersGet(payload, session) {
  var id = str((payload || {}).id);
  var row = dbFindById('User_Master', id);
  if (!row) throw new Error('User ' + id + ' was not found.');
  return userPublic_(row);
}

/** Roles, modules and statuses, so the form never hard-codes a list. */
function usersOptions(payload, session) {
  return {
    roles: ROLES.map(function (role) {
      return {
        role: role,
        permissions: PERMISSIONS[role] || [],
        isAdmin: role === 'Admin',
        /* Said plainly on the form: granting Admin grants both departments,
           whatever the module boxes are set to. */
        grantsAllModules: role === 'Admin'
      };
    }),
    modules: MODULE_CODES.map(function (c) {
      return {
        code: c,
        label: MODULES[c].label,
        department: MODULES[c].department,
        itemType: MODULES[c].itemType,
        blurb: MODULES[c].blurb
      };
    }),
    statuses: USER_STATUSES,
    defaultItemType: setting('DEFAULT_ITEM_TYPE', MODULES.FG.itemType)
  };
}

/* ---------------- guards ---------------- */

function activeAdmins_() {
  return dbRead('User_Master').filter(function (r) {
    return str(r['Role']) === 'Admin' && normKey(r['Status']) === 'active';
  });
}

/**
 * Refuses a change an administrator would make to their own access.
 *
 * Not paternalism: an Admin who demotes themselves, or deactivates
 * themselves, cannot undo it, and if they were the last Admin nobody can.
 * Another Admin can still do any of it to them.
 */
function userNotSelf_(session, row, what) {
  if (normKey(row['Email']) === normKey(session.email)) {
    throw new Error('You cannot change your own ' + what + '. Ask another administrator to do it.');
  }
}

/** Refuses anything that would leave the company with no active Admin. */
function userKeepsAnAdmin_(row, nextRole, nextStatus) {
  var wasAdmin = str(row['Role']) === 'Admin' && normKey(row['Status']) === 'active';
  if (!wasAdmin) return;

  var stillAdmin = str(nextRole) === 'Admin' && normKey(nextStatus) === 'active';
  if (stillAdmin) return;

  if (activeAdmins_().length <= 1) {
    throw new Error(
      str(row['Name']) + ' is the only active administrator. Make somebody else an ' +
      'administrator first, or nobody will be able to manage users.'
    );
  }
}

/* ---------------- writing ---------------- */

/**
 * Cleans and checks what the browser sent. Returns only the columns a user may
 * write, already normalised.
 */
function userClean_(values, isCreate, existing) {
  var v = values || {};
  var out = {};

  USER_FIELDS.forEach(function (f) {
    if (Object.prototype.hasOwnProperty.call(v, f)) out[f] = str(v[f]);
  });

  /* ---- name ---- */
  if (isCreate || Object.prototype.hasOwnProperty.call(out, 'Name')) {
    require_(out['Name'], 'Name');
    if (str(out['Name']).length < 2) throw new Error('Name is too short to be a name.');
  }

  /* ---- email: the identity, and the only way in ---- */
  if (Object.prototype.hasOwnProperty.call(out, 'Email')) {
    out['Email'] = str(out['Email']).toLowerCase();
    if (!isEmail_(out['Email'])) throw new Error('Email is not a valid address.');
  }
  if (isCreate) require_(out['Email'], 'Email');

  /* ---- role ---- */
  if (isCreate && !str(out['Role'])) out['Role'] = 'Read Only';
  if (Object.prototype.hasOwnProperty.call(out, 'Role')) {
    requireOneOf_(str(out['Role']), ROLES, 'Role');
  }

  /* ---- status ---- */
  if (isCreate && !str(out['Status'])) out['Status'] = 'Active';
  if (Object.prototype.hasOwnProperty.call(out, 'Status')) {
    var want = str(out['Status']);
    want = want.charAt(0).toUpperCase() + want.substring(1).toLowerCase();
    requireOneOf_(want, USER_STATUSES, 'Status');
    out['Status'] = want;
  }

  /* ---- phone ---- */
  if (str(out['Phone'])) {
    var digits = str(out['Phone']).replace(/\D/g, '');
    if (digits.length === 12 && digits.indexOf('91') === 0) digits = digits.substring(2);
    if (digits.length === 11 && digits.charAt(0) === '0') digits = digits.substring(1);
    if (digits.length !== 10) throw new Error('Phone must be a 10 digit Indian number.');
    out['Phone'] = digits;
  }

  /* ---- modules ---- */
  if (Object.prototype.hasOwnProperty.call(out, 'Modules')) {
    // The browser may send an array; str() would make a mess of it.
    var raw = Object.prototype.hasOwnProperty.call(v, 'Modules') ? v['Modules'] : '';
    out['Modules'] = modulesToCell_(
      Object.prototype.toString.call(raw) === '[object Array]' ? raw : String(raw === null || raw === undefined ? '' : raw).split(/[,;|]/)
    );
  }

  var role = Object.prototype.hasOwnProperty.call(out, 'Role') ? str(out['Role'])
           : (existing ? str(existing['Role']) : '');
  var modulesCell = Object.prototype.hasOwnProperty.call(out, 'Modules') ? str(out['Modules'])
           : (existing ? str(existing['Modules']) : '');

  if (role === 'Admin') {
    // An Admin holds both whatever the cell says. Writing them in keeps the
    // sheet readable instead of leaving a blank that looks like no access.
    out['Modules'] = MODULE_CODES.join(',');
  } else if (!parseModules_(modulesCell).length) {
    throw new Error(
      'Give this user at least one module: ' +
      MODULE_CODES.map(function (c) { return MODULES[c].label; }).join(' or ') +
      '. Without one they can sign in but will see no stock at all.'
    );
  }

  return out;
}

/**
 * Creates or updates one user, and returns the row as it now stands.
 *
 * Read back after writing, so the screen shows what was saved rather than what
 * was sent.
 */
function usersSave(payload, session) {
  var p = payload || {};
  var id = str(p.id);
  var isCreate = !id;
  var existing = null;

  if (!isCreate) {
    existing = dbFindById('User_Master', id);
    if (!existing) throw new Error('User ' + id + ' was not found.');
  }

  var values = userClean_(p.values || {}, isCreate, existing);

  if (!isCreate) {
    // Identity and access to one's own account are another Admin's business.
    if (Object.prototype.hasOwnProperty.call(values, 'Role') &&
        str(values['Role']) !== str(existing['Role'])) {
      userNotSelf_(session, existing, 'role');
    }
    if (Object.prototype.hasOwnProperty.call(values, 'Status') &&
        str(values['Status']) !== str(existing['Status'])) {
      userNotSelf_(session, existing, 'status');
    }
    if (Object.prototype.hasOwnProperty.call(values, 'Email') &&
        normKey(values['Email']) !== normKey(existing['Email'])) {
      userNotSelf_(session, existing, 'email address');
    }

    userKeepsAnAdmin_(
      existing,
      Object.prototype.hasOwnProperty.call(values, 'Role') ? values['Role'] : existing['Role'],
      Object.prototype.hasOwnProperty.call(values, 'Status') ? values['Status'] : existing['Status']
    );
  }

  return withLock(function () {
    dbInvalidate('User_Master');

    // Checked inside the lock, so two administrators cannot add the same
    // address at the same moment.
    if (Object.prototype.hasOwnProperty.call(values, 'Email')) {
      var clash = dbFindBy('User_Master', 'Email', str(values['Email']).toLowerCase());
      if (clash && str(clash['User ID']) !== id) {
        throw new Error(
          str(values['Email']) + ' is already registered to ' + str(clash['Name']) +
          ' (' + str(clash['User ID']) + ').'
        );
      }
    }

    var savedId;

    if (isCreate) {
      var record = {};
      Object.keys(values).forEach(function (f) { record[f] = values[f]; });
      record['Created By'] = session.email;
      var created = dbInsert('User_Master', record);
      savedId = str(created['User ID']);
      audit(session.email, 'USER_CREATE', 'User_Master', savedId, null, values, 'api');

    } else {
      savedId = id;
      var before = {};
      var changes = {};
      Object.keys(values).forEach(function (f) {
        if (String(existing[f] === null || existing[f] === undefined ? '' : existing[f]).trim() === String(values[f]).trim()) return;
        before[f] = existing[f];
        changes[f] = values[f];
      });

      if (!Object.keys(changes).length) {
        return { saved: false, unchanged: true, record: userPublic_(existing) };
      }

      dbUpdate('User_Master', id, changes, session.email);
      audit(session.email, 'USER_UPDATE', 'User_Master', id, before, changes, 'api');
    }

    dbInvalidate('User_Master');
    var fresh = dbFindById('User_Master', savedId);
    if (!fresh) throw new Error('The user was written but could not be read back. Check the sheet.');

    return {
      saved: true,
      created: isCreate,
      record: userPublic_(fresh),
      /* Said out loud, because a new user is not notified by this: there is no
         password to send, and no invitation email. */
      note: isCreate
        ? str(fresh['Name']) + ' can sign in at once by asking for a code at ' +
          str(fresh['Email']) + '. Nothing was emailed to them just now.'
        : ''
    };
  });
}

/** Activates or deactivates a user. This is what we have instead of delete. */
function usersSetStatus(payload, session) {
  var p = payload || {};
  var id = str(p.id);
  var row = dbFindById('User_Master', id);
  if (!row) throw new Error('User ' + id + ' was not found.');

  var want = str(p.status);
  want = want.charAt(0).toUpperCase() + want.substring(1).toLowerCase();
  requireOneOf_(want, USER_STATUSES, 'Status');

  if (str(row['Status']) === want) return { changed: false, status: want };

  userNotSelf_(session, row, 'status');
  userKeepsAnAdmin_(row, row['Role'], want);

  dbUpdate('User_Master', id, { 'Status': want }, session.email);
  audit(session.email, 'USER_STATUS', 'User_Master', id,
        { 'Status': row['Status'] }, { 'Status': want }, 'api');

  return {
    changed: true, status: want, id: id, name: str(row['Name']),
    note: want === 'Inactive'
      ? str(row['Name']) + ' is signed out of every device on their next request, and can no longer ask for a code.'
      : ''
  };
}

/**
 * Grants or revokes modules without touching anything else.
 *
 * Separate from usersSave because this is the change an administrator makes
 * most often, and it should be one click with one audit line, not a trip
 * through the whole form.
 */
function usersSetModules(payload, session) {
  var p = payload || {};
  var id = str(p.id);
  var row = dbFindById('User_Master', id);
  if (!row) throw new Error('User ' + id + ' was not found.');

  if (str(row['Role']) === 'Admin') {
    throw new Error(
      str(row['Name']) + ' is an administrator, so both modules are held by the role itself. ' +
      'Change the role first if that access should be narrowed.'
    );
  }

  var raw = p.modules;
  var cell = modulesToCell_(
    Object.prototype.toString.call(raw) === '[object Array]' ? raw
      : String(raw === null || raw === undefined ? '' : raw).split(/[,;|]/)
  );

  if (!parseModules_(cell).length) {
    throw new Error(
      'Give this user at least one module, or deactivate the account instead. ' +
      'A user with no module can sign in and see no stock, which looks like a fault.'
    );
  }

  if (str(row['Modules']) === cell) {
    return { changed: false, modules: parseModules_(cell) };
  }

  dbUpdate('User_Master', id, { 'Modules': cell }, session.email);
  audit(session.email, 'USER_MODULES', 'User_Master', id,
        { 'Modules': row['Modules'] }, { 'Modules': cell }, 'api');

  var now = parseModules_(cell);
  return {
    changed: true,
    id: id,
    name: str(row['Name']),
    modules: now,
    moduleLabels: now.map(moduleLabel_),
    note: 'Takes effect on their very next request; they do not have to sign in again.'
  };
}
