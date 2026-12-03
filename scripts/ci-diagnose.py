"""Preserve a CI command's exit status and expose failure output as an annotation.

Actions log storage may be unreachable in restricted development environments;
check annotations remain available through api.github.com. Never use for commands
that print credentials or authentication responses.

The tail alone loses early failures: a suite that fails at test 40 and keeps
printing passing tests until test 700 pushes those first errors out of the
window. So failures are also collected as they stream past and reported ahead
of the tail, with their own test names.
"""
import re
import shutil
import subprocess
import sys
from collections import deque

lines = deque(maxlen=300)
# A failing test's own message, kept even after the tail window moves past it.
failures = deque(maxlen=120)
context = 0
FAILURE_MARKERS = re.compile(
    r'\[E\]|EXCEPTION CAUGHT BY|AssertionError|TypeError:|ReferenceError:|SyntaxError:|^Error:|'
    r'^\s+at .+?:\d+:\d+(?:\)|$)|^The following .* was thrown|'
    r'Test failed\. See exception logs above|^\s*Expected:|^\s*Actual:|'
    r'Which: .*|^\s*test/.*\.dart:\d+:\d+|^════|'
    r'overflowed by|^The relevant error-causing widget was|^\s*Row|^\s*Column'
)
# The child prints UTF-8 (Arabic test names, file paths). Windows would decode it
# with the console code page and stop the run with a UnicodeDecodeError that says
# nothing about the tests, so both directions are pinned to UTF-8.
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
command = [shutil.which(sys.argv[1]) or sys.argv[1], *sys.argv[2:]]
if sys.platform == 'win32' and command[0].lower().endswith(('.bat', '.cmd')):
    command = ['cmd.exe', '/d', '/c', *command]
process = subprocess.Popen(
    command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    text=True, encoding='utf-8', errors='replace',
)
assert process.stdout is not None
for line in process.stdout:
    line = re.sub(r'''postgres(?:ql)?://[^\s"']+''', '[DATABASE URL REDACTED]', line, flags=re.IGNORECASE)
    print(line, end='', flush=True)
    stripped = line.rstrip()
    lines.append(stripped)
    if FAILURE_MARKERS.search(stripped):
        failures.append(stripped)
        context = 6
    elif context:
        # The line that names the failure usually follows its header; keep a
        # short window so "A RenderFlex overflowed by 42 pixels" survives.
        failures.append(stripped)
        context -= 1
code = process.wait()
if code:
    # GitHub truncates individual annotation messages; split rather than lose
    # the actual exception behind dependency or progress output. Failures come
    # first so they survive truncation.
    captured = '\n'.join(failures)[-12000:]
    tail = '\n'.join(lines)[-15000:]
    message = f'--- failure lines ---\n{captured}\n--- tail ---\n{tail}'
    chunks = [message[index:index + 3000] for index in range(0, len(message), 3000)]
    for index, chunk in enumerate(chunks, start=1):
        for raw, escaped in [('%', '%25'), ('\r', '%0D'), ('\n', '%0A')]:
            chunk = chunk.replace(raw, escaped)
        print(f'::error title=Command failure {index}/{len(chunks)}::{chunk}')
sys.exit(code)
