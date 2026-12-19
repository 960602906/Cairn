def parse_kv(text: str) -> dict[str, str]:
    result: dict[str, str] = {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        parts = stripped.split("=")
        if len(parts) == 2:
            result[parts[0].strip()] = parts[1].strip()
    return result
