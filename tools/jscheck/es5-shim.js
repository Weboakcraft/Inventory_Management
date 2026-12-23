// ES3 engine: add the Array/Object/String methods the code under test uses.
if (!Array.prototype.forEach) Array.prototype.forEach = function (f, t) {
  for (var i = 0; i < this.length; i++) f.call(t, this[i], i, this);
};
if (!Array.prototype.map) Array.prototype.map = function (f, t) {
  var o = []; for (var i = 0; i < this.length; i++) o[i] = f.call(t, this[i], i, this); return o;
};
if (!Array.prototype.filter) Array.prototype.filter = function (f, t) {
  var o = []; for (var i = 0; i < this.length; i++) if (f.call(t, this[i], i, this)) o.push(this[i]); return o;
};
if (!Array.prototype.indexOf) Array.prototype.indexOf = function (v) {
  for (var i = 0; i < this.length; i++) if (this[i] === v) return i; return -1;
};
if (!Array.prototype.some) Array.prototype.some = function (f, t) {
  for (var i = 0; i < this.length; i++) if (f.call(t, this[i], i, this)) return true; return false;
};
if (!Array.prototype.reduce) Array.prototype.reduce = function (f, a) {
  var i = 0; if (arguments.length < 2) { a = this[0]; i = 1; }
  for (; i < this.length; i++) a = f(a, this[i], i, this); return a;
};
if (!Array.isArray) Array.isArray = function (v) { return Object.prototype.toString.call(v) === '[object Array]'; };
if (!Object.keys) Object.keys = function (o) { var k = []; for (var n in o) if (o.hasOwnProperty(n)) k.push(n); return k; };
if (!String.prototype.trim) String.prototype.trim = function () { return this.replace(/^\s+|\s+$/g, ''); };
if (typeof JSON === 'undefined') {
  JSON = { stringify: function s(v) {
    if (v === null) return 'null';
    if (typeof v === 'string') return '"' + v.replace(/"/g, '\\"') + '"';
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v === 'undefined') return undefined;
    if (Array.isArray(v)) { var a = []; for (var i = 0; i < v.length; i++) a.push(s(v[i]) || 'null'); return '[' + a.join(',') + ']'; }
    var p = [], ks = Object.keys(v);
    for (var j = 0; j < ks.length; j++) { var t = s(v[ks[j]]); if (t !== undefined) p.push('"' + ks[j] + '":' + t); }
    return '{' + p.join(',') + '}';
  } };
}
