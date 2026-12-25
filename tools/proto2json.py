"""Convert CIG's telemetry .proto files (tools/proto/sc/game/telemetry/v1/*.proto, from the Star Citizen SDK) into a compact JSON schema used by the Go decoder.
Handles proto3 messages, nested messages/enums, optional/repeated fields and reserved lines."""
import json, re, sys
SCALARS = {"double","float","int32","int64","uint32","uint64","sint32","sint64","fixed32","fixed64","sfixed32","sfixed64","bool","string","bytes"}
src = "\n".join(open(f).read() for f in sys.argv[1:-1])   # one or more .proto files (CIG's SDK: api.proto + types.proto)
src = src.replace("sc.game.telemetry.v1.", "")   # fully qualified type names (one package)
src = re.sub(r"//.*", "", src)
tokens = re.findall(r"[A-Za-z_][\w.]*|\d+|[{}=;]", src)
messages, enums = {}, {}
stack = []  # (kind, fullname)
i = 0
def full(name): return ".".join([n for k, n in stack] + [name])
while i < len(tokens):
    t = tokens[i]
    if t in ("message", "enum") and i + 2 < len(tokens) and tokens[i+2] == "{":
        name = full(tokens[i+1]); stack.append((t, name.split(".")[-1]))
        (messages if t == "message" else enums)[name] = {} if t == "enum" else {"fields": {}}
        i += 3; continue
    if t == "service":
        depth = 0
        while i < len(tokens):
            if tokens[i] == "{": depth += 1
            if tokens[i] == "}":
                depth -= 1
                if depth == 0: break
            i += 1
        i += 1; continue
    if t == "}":
        if stack: stack.pop()
        i += 1; continue
    if t in ("syntax", "package", "reserved", "option", "import"):
        while tokens[i] != ";": i += 1
        i += 1; continue
    if stack and stack[-1][0] == "enum" and i + 3 < len(tokens) and tokens[i+1] == "=":
        enums[".".join(n for k, n in stack)][tokens[i+2]] = t
        i += 4; continue
    if stack and stack[-1][0] == "message":
        label = ""
        if t in ("optional", "repeated"): label = t; i += 1; t = tokens[i]
        typ, name, num = t, tokens[i+1], tokens[i+3]
        messages[".".join(n for k, n in stack)]["fields"][num] = {"name": name, "type": typ, "repeated": label == "repeated"}
        i += 5; continue
    i += 1
# resolve type references (relative to the enclosing message scope)
def resolve(scope, typ):
    if typ in SCALARS: return "scalar", typ
    parts = scope.split(".")
    for k in range(len(parts), -1, -1):
        cand = ".".join(parts[:k] + [typ]) if k else typ
        if cand in messages: return "message", cand
        if cand in enums: return "enum", cand
    raise SystemExit(f"unresolved type {typ} in {scope}")
for mname, m in messages.items():
    for f in m["fields"].values():
        f["kind"], f["ref"] = resolve(mname, f["type"])
json.dump({"messages": messages, "enums": enums}, open(sys.argv[-1], "w"), separators=(",", ":"))
print(len(messages), "messages,", len(enums), "enums")
