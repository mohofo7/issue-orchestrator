export const STYLE = `
:root {
  --bg: #fff; --panel: #f5f7f7; --line: #d3dada; --field: #7d8a8a; --text: #172121; --muted: #526060;
  --accent: #0b6b62; --accent-hover: #08544d; --on-accent: #fff; --tint: #e3f2f0;
  --bad: #a8261c; --bad-tint: #fdecea;
  color: var(--text); background: var(--bg);
  font: 1rem/1.5 system-ui, sans-serif; accent-color: var(--accent);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121818; --panel: #1a2222; --line: #324040; --field: #748585; --text: #e6eded; --muted: #a3b2b2;
    --accent: #5cc7ba; --accent-hover: #83d8cd; --on-accent: #06201d; --tint: #17332f;
    --bad: #ff9d92; --bad-tint: #3a1d1a;
  }
}
* { box-sizing: border-box; }
::selection { background: var(--accent); color: var(--on-accent); }
body { margin: 0; }
h1 { font-size: 1.5rem; line-height: 1.25; margin: 0 0 1rem; overflow-wrap: anywhere; }
h2 { font-size: 1.2rem; margin: 2.5rem 0 .5rem; }
h3 { font-size: 1rem; margin: 1.5rem 0 .25rem; }
p { margin: 0 0 1rem; max-width: 70ch; }
a { color: var(--accent); text-underline-offset: .2em; }
code, .code { font: .875rem/1.5 ui-monospace, monospace; }
code { overflow-wrap: anywhere; white-space: pre-line; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
header { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: .625rem 1.5rem; border-bottom: 1px solid var(--line); }
header form { display: flex; align-items: center; gap: .75rem; color: var(--muted); }
.brand { color: var(--text); font-weight: 600; text-decoration: none; }
.shell { display: grid; grid-template-columns: 16rem minmax(0, 1fr); min-height: calc(100vh - 3.5rem); }
nav { background: var(--panel); border-right: 1px solid var(--line); padding: 1.5rem .75rem; }
nav h2 { font-size: .875rem; color: var(--muted); margin: 0 .75rem .25rem; }
nav ul { list-style: none; margin: 0 0 1.5rem; padding: 0; }
nav p { margin: 0 .75rem; }
nav a { display: block; padding: .375rem .75rem; border-radius: 6px; color: var(--text); text-decoration: none; overflow-wrap: anywhere; }
nav a:hover { background: var(--line); }
nav a[aria-current] { background: var(--tint); color: var(--accent); font-weight: 600; }
main { padding: 2rem 2.5rem 4rem; max-width: 64rem; }
.message { margin: 18vh auto 0; max-width: 34rem; }
.row { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: .5rem 2rem; padding: 1rem 0; border-top: 1px solid var(--line); }
label, legend { font-weight: 600; }
.hint { color: var(--muted); font-size: .875rem; font-weight: 400; }
.hint > span { display: block; }
.override { color: var(--text); }
input:not([type=checkbox]), textarea { width: 100%; padding: .5rem .625rem; border: 1px solid var(--field); border-radius: 6px; background: var(--bg); color: inherit; font: inherit; }
textarea { resize: vertical; display: block; }
textarea.code { font: .875rem/1.5 ui-monospace, monospace; }
input[readonly] { background: var(--panel); color: var(--muted); }
[aria-invalid] { border-color: var(--bad) !important; }
.error { color: var(--bad); margin: .375rem 0 0; }
.error[role=alert], .notice { padding: .625rem .875rem; border-radius: 6px; margin: 0 0 1rem; white-space: pre-line; }
.error[role=alert] { background: var(--bad-tint); }
.notice { background: var(--tint); }
.actions { padding-top: 1rem; border-top: 1px solid var(--line); }
button, .button { display: inline-block; padding: .5rem 1rem; border: 1px solid var(--accent); border-radius: 6px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
button:hover, .button:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.secondary { background: none; color: var(--accent); }
.secondary:hover { background: var(--tint); }
.quiet { background: none; border-color: var(--field); color: var(--text); padding: .25rem .75rem; font-weight: 400; }
.quiet:hover { background: var(--panel); border-color: var(--field); }
.danger, .danger:hover { background: none; border-color: var(--bad); color: var(--bad); }
.danger:hover { background: var(--bad-tint); }
.list { list-style: none; margin: 0 0 1rem; padding: 0; }
.list li { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: .25rem 2rem; padding: .625rem 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
fieldset { border: 0; border-top: 1px solid var(--line); margin: 0; padding: 1rem 0; }
legend { float: left; width: 100%; padding: 0; }
legend + * { clear: both; }
.check { display: flex; gap: .625rem; padding: .375rem 0; font-weight: 400; align-items: baseline; }
details { margin-top: 2rem; }
summary { cursor: pointer; color: var(--muted); }
details form { padding-top: .75rem; }
@media (max-width: 48rem) {
  .shell { display: block; }
  nav { border-right: 0; border-bottom: 1px solid var(--line); padding: 1rem .75rem 0; }
  main { padding: 1.5rem; }
  .row, .list li { grid-template-columns: minmax(0, 1fr); }
}
`;
