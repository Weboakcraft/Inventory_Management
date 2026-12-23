# jscheck — checking the backend without Node

The backend is Google Apps Script: ES5 JavaScript that normally only runs
inside Google. There is no Node on the Windows machine this project is
maintained from, so these harnesses run under `cscript`, which ships with
Windows and whose JScript engine parses the same ES5.

They are not a substitute for running the thing. They catch the two failures
that are expensive to find in the Script editor: a file that will not parse at
all, and access control that is subtly wrong.

```
cscript //nologo //E:JScript tools\jscheck\syntax-check.js
cscript //nologo //E:JScript tools\jscheck\test-modules.js
cscript //nologo //E:JScript tools\jscheck\test-users.js
cscript //nologo //E:JScript tools\jscheck\test-menu.js
cscript //nologo //E:JScript tools\jscheck\test-import.js
```

| File | Checks |
|---|---|
| `syntax-check.js` | every `backend/*.gs` compiles. It compiles them; it does not run them. |
| `test-modules.js` | the module layer in `Auth.gs`: parsing the `Modules` cell, mapping an `Item Type` to a module, which items and which documents a session may see, and every refusal. |
| `test-users.js` | `Users.gs`: the field checks, and the three lockout guards — nobody changes their own role, the last active Admin survives, and a non-Admin always holds at least one module. |
| `test-menu.js` | the guard in `Setup.gs` that lets the maintenance functions open a dialog only when they are run from the spreadsheet menu. Unguarded, `alert()` from the Script editor parks the run at "Paused" until it times out and throws away every write it made. |
| `test-import.js` | the half of `Import.gs` that decides things: tidying the hand-typed names in the old raw material sheet, the item code it invents from a name, and what `importPlanRows_` would create, skip or report — including a name repeated in the old sheet, a stock figure below zero, and a second run finding everything already here. |
| `es5-shim.js` | JScript is an ES3 engine. This adds `forEach`, `map`, `filter`, `indexOf`, `some`, `reduce`, `Object.keys`, `Array.isArray`, `String.trim` and `JSON`, which the code under test uses and the engine does not have. |

Each harness stubs the Apps Script globals the file under test touches —
`dbRead`, `dbFindBy`, `setting`, `PropertiesService`, `Utilities` — with plain
objects, and asserts against fixtures. Nothing touches the real spreadsheet, so
they can be run as often as you like.

They find the repository themselves, so they work from any checkout. A failure
exits non-zero.

## What they cannot tell you

They do not exercise `SpreadsheetApp`, the sheet, the lock, email, or the HTTP
layer. A green run means the code parses and the access rules decide correctly
on fixtures. It does not mean the deployment works: for that, sign in and look.
