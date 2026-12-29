#!/usr/bin/env python3
"""PreToolUse hook: block edits to live draft data (draft_state.json, draft_data.local.json).

Exit 2 blocks the tool call; any internal error exits 0 so a hook bug never wedges a session.
"""
import json
import os
import posixpath
import re
import shlex
import sys
import tempfile

PROTECTED = {"draft_state.json", "draft_data.local.json"}
BOUNDARY = r"(?=$|[\s'\"|;&)>])"
TARGET_RE = re.compile(
    r"['\"]*((?:[^\s'\"]*/)?(?:draft_state\.json|draft_data\.local\.json))" + BOUNDARY
)
REDIRECT_OP_RE = re.compile(r"^(?:\d*>>?|\d*>\||&>>?|<\S*|\d*<&?)$")
INLINE_REDIRECT_RE = re.compile(r"^(?:\d*>>?|\d*>\||&>>?|<\S*)\S+")


def _temp_roots():
    roots = ["/tmp", "/private/tmp", tempfile.gettempdir()]
    env_tmp = os.environ.get("TMPDIR")
    if env_tmp:
        roots.append(env_tmp)
    norm_roots = []
    real_roots = []
    for r in roots:
        nr = os.path.normpath(r).rstrip("/")
        rr = os.path.realpath(r).rstrip("/")
        if nr and nr not in norm_roots:
            norm_roots.append(nr)
        if rr and rr not in real_roots:
            real_roots.append(rr)
    return norm_roots, real_roots


def is_temp_path(path):
    if not path:
        return False
    p = path.strip().strip("'\"")
    if not p:
        return False

    for prefix in ("$TMPDIR/", "${TMPDIR}/"):
        if p.startswith(prefix):
            rel = p[len(prefix):]
            if not rel:
                return False
            norm_rel = posixpath.normpath(rel)
            return norm_rel != "." and not norm_rel.startswith("..") and not norm_rel.startswith("/")

    norm_roots, real_roots = _temp_roots()
    norm_p = os.path.normpath(p)
    real_p = os.path.realpath(norm_p)
    in_norm = any(norm_p != r and norm_p.startswith(r + "/") for r in norm_roots)
    in_real = any(real_p != r and real_p.startswith(r + "/") for r in real_roots)
    return in_norm and in_real


def _has_non_temp_target(text):
    for m in TARGET_RE.finditer(text):
        if not is_temp_path(m.group(1)):
            return True
    return False


def _strip_redirections(tokens):
    cleaned = []
    skip_next = False
    for tok in tokens:
        if skip_next:
            skip_next = False
            continue
        if REDIRECT_OP_RE.match(tok):
            skip_next = True
            continue
        if INLINE_REDIRECT_RE.match(tok):
            continue
        cleaned.append(tok)
    return cleaned


def _is_git_clean_ignored(cmd):
    for part in re.split(r"[\n|;&]+", cmd):
        part = part.strip()
        if "git" not in part or "clean" not in part:
            continue
        try:
            tokens = shlex.split(part)
        except Exception:
            tokens = part.split()
        try:
            git_idx = tokens.index("git")
            clean_idx = tokens.index("clean", git_idx + 1)
        except ValueError:
            continue
        for tok in tokens[clean_idx + 1:]:
            if tok == "--":
                break
            if tok.startswith("-") and not tok.startswith("--") and ("x" in tok or "X" in tok):
                return True
    return False


def is_bash_write_target(cmd):
    if not cmd:
        return False

    # 0. git clean -x / -X removes gitignored files (including live draft data)
    if _is_git_clean_ignored(cmd):
        return True

    if not any(p in cmd for p in PROTECTED):
        return False

    # 1. Output redirect >, >>, or >|
    # e.g. echo x > draft_state.json, echo x >| draft_state.json, cat foo >> draft_data.local.json
    for m in re.finditer(
        r"(?:^|[\s\d&])(?:>>?|>\|)\s*['\"]*((?:[^\s'\"]*/)?(?:draft_state\.json|draft_data\.local\.json))" + BOUNDARY,
        cmd,
    ):
        if not is_temp_path(m.group(1)):
            return True

    # 2. tee, rm, mv, truncate
    for part in re.split(r"(?:[\n;&]+|(?<!>)\|)", cmd):
        if re.search(r"\b(?:rm|mv|tee|truncate)\b", part) and _has_non_temp_target(part):
            return True

    # 3. sed -i or sed --in-place
    for part in re.split(r"(?:[\n;&]+|(?<!>)\|)", cmd):
        if re.search(r"\bsed\b[^\n|;&]*(?:-i|--in-place)", part) and _has_non_temp_target(part):
            return True

    # 4. cp ... <protected> as destination (ignoring shell redirections)
    for part in re.split(r"(?:[\n;&]+|(?<!>)\|)", cmd):
        part = part.strip()
        if re.search(r"\bcp\b", part):
            try:
                tokens = shlex.split(part)
            except Exception:
                tokens = part.split()
            for i, tok in enumerate(tokens):
                if tok == "cp":
                    args = [t for t in _strip_redirections(tokens[i + 1:]) if not t.startswith("-")]
                    if len(args) >= 2:
                        dest = args[-1].strip("'\"")
                        if os.path.basename(dest) in PROTECTED and not is_temp_path(dest):
                            return True
    return False


try:
    data = json.load(sys.stdin)
    tool_input = data.get("tool_input") or {}

    # File path edit check (Edit, Write, MultiEdit, NotebookEdit)
    path = tool_input.get("file_path") or ""
    if os.path.basename(path) in PROTECTED and not is_temp_path(path):
        sys.stderr.write(
            "Blocked: %s is live draft data (gitignored, owned by the running server). "
            "Do not edit it directly; use the server API or a DRAFT_STATE_FILE temp copy.\n"
            % os.path.basename(path)
        )
        sys.exit(2)

    # Bash command check
    command = tool_input.get("command") or ""
    if is_bash_write_target(command):
        sys.stderr.write(
            "Blocked: command targets live draft data (draft_state.json / draft_data.local.json). "
            "Do not modify or delete it directly; use the server API or a DRAFT_STATE_FILE temp copy.\n"
        )
        sys.exit(2)
except SystemExit:
    raise
except Exception:
    pass
sys.exit(0)
