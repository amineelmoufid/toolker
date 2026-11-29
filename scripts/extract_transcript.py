import sys
import os
import time
import json
import glob
import subprocess
import re
import html
import urllib.request
import urllib.error
import shutil

COMMON_ABBREVIATIONS = {
    'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'sr.', 'jr.', 'vs.', 'etc.',
    'approx.', 'apt.', 'dept.', 'est.', 'u.s.', 'u.k.', 'e.g.', 'i.e.'
}

OFFICIAL_KEY = "".join(['AIza', 'SyAO', '_FJ2SlqU', '8Q4STEHL', 'GCilw_Y9', '_11qcW8'])
INNERTUBE_URL = f"https://www.youtube.com/youtubei/v1/player?key={OFFICIAL_KEY}"

GOOGLE_AUTH_COOKIE_NAMES = {
    "SID", "HSID", "SSID", "APISID", "SAPISID",
    "__Secure-1PAPISID", "__Secure-3PAPISID",
    "__Secure-1PSID", "__Secure-3PSID",
    "__Secure-1PSIDTS", "__Secure-3PSIDTS",
    "__Secure-1PSIDCC", "__Secure-3PSIDCC",
    "SIDCC", "NID", "AEC", "__Secure-ENID", "__Secure-BUCKET",
    "SEARCH_SAMESITE", "S"
}


def _get_proxy_url():
    proxy = (os.environ.get("YT_PROXY") or "").strip()
    return proxy or None


def _open_url(req, timeout=10):
    proxy = _get_proxy_url()
    if proxy:
        opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({"http": proxy, "https": proxy})
        )
        return opener.open(req, timeout=timeout)
    return urllib.request.urlopen(req, timeout=timeout)


def _is_relevant_auth_cookie(domain, name):
    d = domain.lower().lstrip(".")
    if d == "youtube.com" or d.endswith(".youtube.com"):
        return True
    if d == "google.com" or d.endswith(".google.com"):
        return (
            name in GOOGLE_AUTH_COOKIE_NAMES
            or name.startswith("__Secure-")
            or "SID" in name
        )
    return False


def _iter_auth_cookie_entries(cookie_path="cookies.txt"):
    if not os.path.isfile(cookie_path):
        return {}
    now = time.time()
    clean_map = {}
    try:
        with open(cookie_path, "r", encoding="utf-8", errors="ignore") as f:
            for line in f:
                line_s = line.strip()
                if not line_s or line_s.startswith("#"):
                    continue
                parts = line_s.split("\t")
                if len(parts) < 7:
                    continue
                dom, _flag, path, _sec, exp, name, val = parts[:7]
                if not _is_relevant_auth_cookie(dom, name):
                    continue
                if exp.isdigit():
                    exp_i = int(exp)
                    if exp_i != 0 and exp_i < now:
                        continue
                clean_map[(dom, path, name)] = (name, val, line_s)
    except Exception:
        return {}
    return clean_map


def load_cookie_header(cookie_path="cookies.txt"):
    clean_map = _iter_auth_cookie_entries(cookie_path)
    if not clean_map:
        return None
    # For YouTube HTTP requests, prioritize .youtube.com + core .google.com auth cookies, deduplicated by name
    by_name = {}
    for (dom, _path, name), (_n, val, _raw) in clean_map.items():
        if "youtube.com" in dom or name not in by_name:
            by_name[name] = val
    return "; ".join(f"{k}={v}" for k, v in by_name.items()) if by_name else None


def prepare_clean_cookies_file(cookie_path="cookies.txt"):
    clean_map = _iter_auth_cookie_entries(cookie_path)
    if not clean_map:
        return None
    try:
        clean_file = f"temp_clean_cookies_{os.getpid()}.txt"
        with open(clean_file, "w", encoding="utf-8") as out:
            out.write("# Netscape HTTP Cookie File\n")
            for _name, _val, raw_line in clean_map.values():
                out.write(raw_line + "\n")
        return clean_file
    except Exception:
        return None


def interpolate_words(text, start, end):
    words = [w for w in text.split() if w]
    if not words:
        return []
    duration = max(0.2, end - start)
    time_per_word = duration / len(words)
    result = []
    curr_start = start
    for w in words:
        w_end = round(curr_start + time_per_word, 2)
        result.append({
            "text": w,
            "start": round(curr_start, 2),
            "end": w_end
        })
        curr_start = w_end
    return result


def build_sentences_from_words(raw_words):
    if not raw_words:
        return []

    clean_words = []
    prev_text = ""
    prev_end = -1.0

    for w in raw_words:
        t = str(w.get('text', '')).strip()
        t = re.sub(r'^[>\s]+', '', t)
        if re.match(r'^\[.*?\]$', t) or re.match(r'^\(.*?\)$', t):
            continue
        t = t.replace('♪', '').replace('♫', '').strip()
        if not t:
            continue

        w_start = round(float(w.get('start', 0)), 2)
        w_end = round(float(w.get('end', w_start + 0.3)), 2)

        # Only collapse rolling ASR duplicates with overlapping timestamps (preserve real repeated words like "nous nous")
        w_clean = re.sub(r'[^\w]', '', t, flags=re.UNICODE).lower()
        p_clean = re.sub(r'[^\w]', '', prev_text, flags=re.UNICODE).lower()
        if w_clean and w_clean == p_clean and w_start < (prev_end - 0.05):
            continue

        clean_words.append({
            "text": t,
            "start": w_start,
            "end": w_end
        })
        prev_text = t
        prev_end = w_end

    if not clean_words:
        return []

    sentences = []
    curr = []

    for i, w in enumerate(clean_words):
        curr.append(w)
        txt = w['text']
        is_last = (i == len(clean_words) - 1)

        ends_punct = bool(re.search(r'[.?!؟。！？…][\"\'”’]?$', txt)) and (txt.lower() not in COMMON_ABBREVIATIONS)
        is_pause = False
        if i < len(clean_words) - 1:
            gap = clean_words[i + 1]['start'] - w['end']
            if gap >= 1.5 and len(curr) >= 8:
                is_pause = True

        is_runaway = len(curr) >= 35
        should_break = is_last or ends_punct or is_pause or is_runaway

        if should_break and curr:
            for j in range(1, len(curr)):
                if curr[j]['start'] < curr[j - 1]['start']:
                    curr[j]['start'] = curr[j - 1]['end']
                if curr[j]['end'] <= curr[j]['start']:
                    curr[j]['end'] = round(curr[j]['start'] + 0.25, 2)

            s_text = " ".join(item['text'] for item in curr).strip()
            if s_text:
                s_text = s_text[0].upper() + s_text[1:]
                curr[0]['text'] = curr[0]['text'][0].upper() + curr[0]['text'][1:]

            if not re.search(r'[.?!؟。！？…][\"\'”’]?$', s_text):
                s_text = re.sub(r'[,;:-]$', '', s_text) + '.'
                curr[-1]['text'] = re.sub(r'[,;:-]$', '', curr[-1]['text']) + '.'

            s_start = curr[0]['start']
            s_end = max(curr[-1]['end'], round(s_start + 0.5, 2))

            sentences.append({
                "id": f"cue-{len(sentences) + 1}",
                "start": s_start,
                "end": s_end,
                "text": s_text,
                "words": list(curr)
            })
            curr = []

    for i in range(len(sentences) - 1):
        if sentences[i]['end'] > sentences[i + 1]['start']:
            sentences[i]['end'] = sentences[i + 1]['start']
        if sentences[i]['end'] <= sentences[i]['start']:
            sentences[i]['end'] = round(sentences[i]['start'] + 0.5, 2)

    return sentences


def parse_timedtext_xml(xml_content):
    if not xml_content or not xml_content.strip().startswith('<'):
        return []

    all_words = []

    # 1. srv3 format: <p t="ms" d="ms"><s>word1</s><s t="ms">word2</s></p>
    p_pattern = re.compile(r'<p\s+([^>]*)>([\s\S]*?)<\/p>')
    s_pattern = re.compile(r'<s(?:\s+t="(\d+)")?[^>]*>([\s\S]*?)<\/s>')

    for p_match in p_pattern.finditer(xml_content):
        attrs = p_match.group(1)
        t_attr = re.search(r'\bt="(\d+)"', attrs)
        if not t_attr:
            continue
        d_attr = re.search(r'\bd="(\d+)"', attrs)
        p_start_ms = int(t_attr.group(1))
        p_dur_ms = int(d_attr.group(1)) if d_attr else 2500
        inner = p_match.group(2).strip()
        if not inner or (inner.startswith('[') and inner.endswith(']')):
            continue

        s_matches = list(s_pattern.finditer(inner))
        if s_matches:
            for sm in s_matches:
                s_offset_ms = int(sm.group(1)) if sm.group(1) else 0
                w_text = html.unescape(sm.group(2)).strip()
                if not w_text:
                    continue
                w_start = round((p_start_ms + s_offset_ms) / 1000.0, 2)
                all_words.append({
                    "text": w_text,
                    "start": w_start,
                    "end": round(w_start + 0.35, 2)
                })
        else:
            clean_text = html.unescape(re.sub(r'<[^>]+>', '', inner)).strip()
            if clean_text:
                raw_words = [w for w in clean_text.split() if w]
                w_dur = (p_dur_ms / 1000.0) / max(len(raw_words), 1)
                start_s = p_start_ms / 1000.0
                for idx, w in enumerate(raw_words):
                    w_s = round(start_s + idx * w_dur, 2)
                    all_words.append({
                        "text": w,
                        "start": w_s,
                        "end": round(start_s + (idx + 1) * w_dur, 2)
                    })

    # 2. Classic format: <text start="s" dur="s">text</text>
    if not all_words:
        t_pattern = re.compile(r'<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>')
        for tm in t_pattern.finditer(xml_content):
            start = float(tm.group(1))
            dur = float(tm.group(2)) if tm.group(2) else 2.5
            text = html.unescape(re.sub(r'<[^>]+>', '', tm.group(3))).strip()
            if not text or (text.startswith('[') and text.endswith(']')):
                continue
            words = [w for w in text.split() if w]
            w_dur = dur / max(len(words), 1)
            for idx, w in enumerate(words):
                w_s = round(start + idx * w_dur, 2)
                all_words.append({
                    "text": w,
                    "start": w_s,
                    "end": round(start + (idx + 1) * w_dur, 2)
                })

    for i in range(len(all_words) - 1):
        all_words[i]["end"] = min(round(all_words[i]["start"] + 1.2, 2), all_words[i + 1]["start"])
        if all_words[i]["end"] <= all_words[i]["start"]:
            all_words[i]["end"] = round(all_words[i]["start"] + 0.25, 2)

    return all_words


def _pick_track_by_lang(caption_tracks, lang_prefix):
    p_code = lang_prefix.lower().split('-')[0]
    for t in caption_tracks:
        if t.get('kind') != 'asr' and not t.get('vssId', '').startswith('t.') and t.get('languageCode', '').lower().startswith(p_code):
            return t
    for t in caption_tracks:
        if not t.get('vssId', '').startswith('t.') and t.get('languageCode', '').lower().startswith(p_code):
            return t
    for t in caption_tracks:
        if t.get('languageCode', '').lower().startswith(p_code):
            return t
    return None


def detect_lang_from_title(video_title):
    if not video_title:
        return None
    v_lower = video_title.lower()
    if re.search(r'[éèêëàâôûùçîïœæ]|\b(french|français|pourquoi|avec|une|chapitre|bonjour|aujourd)\b', v_lower):
        return 'fr'
    if re.search(r'[\u0600-\u06FF\u0750-\u077F]', video_title):
        return 'ar'
    if re.search(r'[áéíóúüñ¿¡]|\b(spanish|español|por qué|cuando|cómo|qué)\b', v_lower):
        return 'es'
    if re.search(r'[äöüß]|\b(german|deutsch|warum|nicht)\b', v_lower):
        return 'de'
    return None


def select_best_innertube_track(caption_tracks, audio_tracks=None, preferred_lang=None, video_title="", default_audio_track_index=0):
    if not caption_tracks:
        return None

    # 1. Preferred language requested
    if preferred_lang:
        match = _pick_track_by_lang(caption_tracks, preferred_lang)
        if match:
            return match

    # 2. Audio track correlation from InnerTube using defaultAudioTrackIndex (avoids auto-dubbed tracks beating original)
    if audio_tracks and isinstance(audio_tracks, list) and len(audio_tracks) > 0:
        idx = default_audio_track_index if isinstance(default_audio_track_index, int) and 0 <= default_audio_track_index < len(audio_tracks) else 0
        def_audio = audio_tracks[idx]
        audio_track_id = def_audio.get('audioTrackId', '')
        if audio_track_id:
            audio_lang = audio_track_id.split('.')[0].split('-')[0].lower()
            if audio_lang:
                match = _pick_track_by_lang(caption_tracks, audio_lang)
                if match:
                    return match

        def_cap_idx = def_audio.get('defaultCaptionTrackIndex')
        if isinstance(def_cap_idx, int) and 0 <= def_cap_idx < len(caption_tracks):
            return caption_tracks[def_cap_idx]

        indices = def_audio.get('captionTrackIndices', [])
        if indices and isinstance(indices, list) and len(indices) == 1 and isinstance(indices[0], int) and 0 <= indices[0] < len(caption_tracks):
            return caption_tracks[indices[0]]

    # 3. Detect from video title
    title_lang = detect_lang_from_title(video_title)
    if title_lang:
        match = _pick_track_by_lang(caption_tracks, title_lang)
        if match:
            return match

    # 4. Standard preferred language priorities: English, French (manual first, then ASR)
    for code in ['en', 'fr']:
        for t in caption_tracks:
            if t.get('kind') != 'asr' and t.get('languageCode', '').lower().startswith(code):
                return t
    for code in ['en', 'fr']:
        for t in caption_tracks:
            if t.get('kind') == 'asr' and t.get('languageCode', '').lower().startswith(code):
                return t

    # 5. Non-auto-translated authentic track (avoiding t. translations)
    authentic_tracks = [t for t in caption_tracks if not t.get('vssId', '').startswith('t.')]
    if authentic_tracks:
        manual = [t for t in authentic_tracks if t.get('kind') != 'asr']
        if manual:
            return manual[0]
        return authentic_tracks[0]

    return caption_tracks[0]


def extract_with_innertube(vid, preferred_lang=None, video_title=""):
    print(f"--> [Primary Engine] Extracting via Native Mobile InnerTube API for {vid}...")
    cookie_hdr = load_cookie_header()
    if cookie_hdr:
        print("    [InnerTube] Authenticated session cookies available for fallback")

    clients = [
        {
            "name": "ANDROID",
            "client": {
                "clientName": "ANDROID",
                "clientVersion": "20.10.38",
                "androidSdkVersion": 34
            },
            "ua": "com.google.android.youtube/20.10.38 (Linux; U; Android 14)"
        },
        {
            "name": "ANDROID_SDKLESS",
            "client": {
                "clientName": "ANDROID",
                "clientVersion": "20.10.38",
                "osName": "Android",
                "osVersion": "14"
            },
            "ua": "com.google.android.youtube/20.10.38 (Linux; U; Android 14)"
        },
        {
            "name": "IOS",
            "client": {
                "clientName": "IOS",
                "clientVersion": "20.10.4",
                "deviceMake": "Apple",
                "deviceModel": "iPhone16,2",
                "osName": "iPhone",
                "osVersion": "18.3.2.22D82"
            },
            "ua": "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)"
        },
        {
            "name": "MWEB",
            "client": {
                "clientName": "MWEB",
                "clientVersion": "2.20261120.01.00"
            },
            "ua": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1"
        },
        {
            "name": "WEB_CREATOR",
            "client": {
                "clientName": "WEB_CREATOR",
                "clientVersion": "1.20261120.01.00"
            },
            "ua": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        },
        {
            "name": "WEB",
            "client": {
                "clientName": "WEB",
                "clientVersion": "2.20261120.01.00"
            },
            "ua": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        }
    ]

    for c in clients:
        # Clean unauthenticated attempt first (avoids cloud IP cookie poisoning / stale cookie errors),
        # then retry with authenticated cookies if login is required or tracks were gated
        attempts = [None]
        if cookie_hdr:
            attempts.append(cookie_hdr)

        for attempt_cookie in attempts:
            try:
                payload = {
                    "context": {
                        "client": c["client"]
                    },
                    "videoId": vid
                }
                headers = {
                    "Content-Type": "application/json",
                    "User-Agent": c["ua"]
                }
                if attempt_cookie:
                    headers["Cookie"] = attempt_cookie

                body = json.dumps(payload).encode('utf-8')
                req = urllib.request.Request(INNERTUBE_URL, data=body, headers=headers)
                with _open_url(req, timeout=8) as resp:
                    data = json.loads(resp.read().decode('utf-8'))
                    status = data.get("playabilityStatus", {}).get("status")
                    if status not in ["OK", None]:
                        if status == "LOGIN_REQUIRED" and not attempt_cookie and cookie_hdr:
                            continue
                        print(f"    InnerTube [{c['name']}{' +cookie' if attempt_cookie else ''}] playability: {status}")
                        continue

                    effective_title = video_title or data.get("videoDetails", {}).get("title", "")
                    renderer = data.get("captions", {}).get("playerCaptionsTracklistRenderer", {})
                    caption_tracks = renderer.get("captionTracks", [])
                    audio_tracks = renderer.get("audioTracks", [])
                    default_audio_idx = renderer.get("defaultAudioTrackIndex", 0)

                    if not caption_tracks:
                        continue

                    selected = select_best_innertube_track(
                        caption_tracks, audio_tracks, preferred_lang, effective_title, default_audio_idx
                    )
                    if not selected:
                        continue

                    lang_code = selected.get("languageCode", "en")
                    track_kind = selected.get("kind", "standard")
                    base_url = selected.get("baseUrl", "")
                    if not base_url:
                        continue

                    print(f"    Found track via [{c['name']}]: {lang_code} (kind: {track_kind})")
                    tt_headers = {"User-Agent": c["ua"]}
                    if attempt_cookie:
                        tt_headers["Cookie"] = attempt_cookie

                    srv3_url = base_url if "fmt=" in base_url else f"{base_url}&fmt=srv3"
                    candidate_urls = [srv3_url] if srv3_url == base_url else [srv3_url, base_url]

                    for track_url in candidate_urls:
                        tt_req = urllib.request.Request(track_url, headers=tt_headers)
                        with _open_url(tt_req, timeout=10) as tt_res:
                            xml_content = tt_res.read().decode('utf-8', errors='replace')
                            if not xml_content or not xml_content.strip().startswith('<') or "GoogleSorry" in xml_content:
                                continue

                            raw_words = parse_timedtext_xml(xml_content)
                            if not raw_words:
                                continue

                            sentences = build_sentences_from_words(raw_words)
                            if sentences and len(sentences) > 0:
                                print(f"    ✓ Successfully assembled {len(sentences)} sentences via InnerTube [{c['name']}]")
                                return sentences, lang_code, track_kind, effective_title

            except Exception as e:
                print(f"    InnerTube [{c['name']}{' +cookie' if attempt_cookie else ''}] notice: {e}")

    return None, None, None, video_title


def _pick_best_ytdlp_file(files, preferred_lang=None):
    if preferred_lang:
        p_code = preferred_lang.lower().split('-')[0]
        for suffix in [f".{p_code}-orig.", f".{p_code}.", f".{p_code}-"]:
            for f in files:
                if suffix in f.lower():
                    return f
    for f in files:
        if "-orig." in f.lower():
            return f
    for f in files:
        if ".en." in f.lower() or ".en-" in f.lower():
            return f
    return files[0]


def extract_with_ytdlp(vid, preferred_lang=None):
    print(f"--> [Fallback Engine] Extracting via hardened yt-dlp for {vid}...")
    out_prefix = f"temp_sub_{vid}_{os.getpid()}"

    if preferred_lang:
        p_code = preferred_lang.lower().split('-')[0]
        sub_lang_arg = f"{p_code},{p_code}-orig,{p_code}.*,en,en-orig,fr,fr-orig"
    else:
        sub_lang_arg = "en,en-orig,fr,fr-orig,es,es-orig,ar,de,it,ja,ko,pt,zh"

    base_cmd = [
        "yt-dlp",
        "--skip-download",
        "--write-auto-sub",
        "--write-subs",
        "--sub-langs", sub_lang_arg,
        "--sub-format", "json3",
        "--ignore-errors",
        "--no-warnings",
        "-o", f"{out_prefix}.%(ext)s"
    ]

    if shutil.which("node"):
        base_cmd.extend(["--js-runtimes", "node"])
    elif shutil.which("deno"):
        base_cmd.extend(["--js-runtimes", "deno"])

    proxy = _get_proxy_url()
    if proxy:
        base_cmd.extend(["--proxy", proxy])

    target_url = f"https://www.youtube.com/watch?v={vid}"
    clean_cookie_file = None
    files = []
    res = None

    try:
        # Clean unauthenticated attempt FIRST (automatically uses bgutil-ytdlp-pot-provider at 127.0.0.1:4416 if running)
        try:
            res = subprocess.run(base_cmd + [target_url], capture_output=True, text=True, timeout=45)
        except Exception as e:
            print(f"    yt-dlp execution error: {e}")

        files = glob.glob(f"{out_prefix}*.json3")

        # Authenticated retry SECOND only if unauthenticated failed and cookies exist
        if not files:
            clean_cookie_file = prepare_clean_cookies_file()
            if clean_cookie_file:
                print("    [yt-dlp] Unauthenticated produced no files, retrying with authenticated cookies...")
                cmd_cookies = base_cmd + ["--cookies", clean_cookie_file, target_url]
                try:
                    res = subprocess.run(cmd_cookies, capture_output=True, text=True, timeout=45)
                    files = glob.glob(f"{out_prefix}*.json3")
                except Exception as e:
                    print(f"    yt-dlp authenticated retry error: {e}")

        if not files:
            err_msg = res.stderr[:250] if (res and res.stderr) else "no files created"
            print(f"    yt-dlp produced no json3 files. stderr: {err_msg}")
            return None, None

        chosen_file = _pick_best_ytdlp_file(files, preferred_lang)
        detected_lang = "en"
        for part in chosen_file.split('.'):
            clean_part = part[:-5] if part.endswith('-orig') else part
            if re.match(r'^[a-zA-Z]{2,3}(-[a-zA-Z0-9]+)?$', clean_part):
                detected_lang = clean_part
                break

        with open(chosen_file, "r", encoding="utf-8") as jf:
            data = json.load(jf)

        if not data:
            return None, None

        events = data.get("events", [])
        raw_words = []
        for ev in events:
            tStart = ev.get("tStartMs", 0) / 1000.0
            segs = ev.get("segs", [])
            if not segs:
                continue
            for s in segs:
                w_text = s.get("utf8", "").replace('\n', ' ').strip()
                if not w_text or (w_text.startswith('[') and w_text.endswith(']')):
                    continue
                offset = s.get("tOffsetMs", 0) / 1000.0
                w_start = round(tStart + offset, 2)
                raw_words.append({
                    "text": w_text,
                    "start": w_start,
                    "end": round(w_start + 0.35, 2)
                })

        if not raw_words:
            return None, None

        for i in range(len(raw_words) - 1):
            raw_words[i]["end"] = min(raw_words[i]["start"] + 1.2, raw_words[i + 1]["start"])
            if raw_words[i]["end"] <= raw_words[i]["start"]:
                raw_words[i]["end"] = round(raw_words[i]["start"] + 0.25, 2)

        return build_sentences_from_words(raw_words), detected_lang

    finally:
        if clean_cookie_file and os.path.isfile(clean_cookie_file):
            try:
                os.remove(clean_cookie_file)
            except Exception:
                pass
        for f in glob.glob(f"{out_prefix}*.json3"):
            try:
                os.remove(f)
            except Exception:
                pass


def extract_with_youtube_transcript_api(vid, preferred_lang=None):
    print(f"--> [Fallback Engine] Extracting via youtube_transcript_api for {vid}...")
    try:
        from youtube_transcript_api import YouTubeTranscriptApi
        proxy = _get_proxy_url()
        if proxy:
            try:
                from youtube_transcript_api.proxies import GenericProxyConfig
                api = YouTubeTranscriptApi(proxy_config=GenericProxyConfig(http_url=proxy, https_url=proxy))
            except Exception:
                api = YouTubeTranscriptApi()
        else:
            api = YouTubeTranscriptApi()

        t_list = api.list(vid)
        tracks = list(t_list)
        if not tracks:
            return None, None, None

        selected = None
        if preferred_lang:
            p_code = preferred_lang.lower().split('-')[0]
            for t in tracks:
                if not t.is_generated and t.language_code.lower().startswith(p_code):
                    selected = t
                    break
            if not selected:
                for t in tracks:
                    if t.is_generated and t.language_code.lower().startswith(p_code):
                        selected = t
                        break

        if not selected:
            for code in ['en', 'fr']:
                for t in tracks:
                    if not t.is_generated and t.language_code.lower().startswith(code):
                        selected = t
                        break
                if selected:
                    break

        if not selected:
            for code in ['en', 'fr']:
                for t in tracks:
                    if t.is_generated and t.language_code.lower().startswith(code):
                        selected = t
                        break
                if selected:
                    break

        if not selected:
            selected = tracks[0]

        print(f"    Selected ytta track: {selected.language} ({selected.language_code}), generated: {selected.is_generated}")
        snippets = selected.fetch()
        raw_words = []
        for s in snippets:
            raw_text = s.get('text', '') if isinstance(s, dict) else getattr(s, 'text', '')
            raw_start = float(s.get('start', 0)) if isinstance(s, dict) else float(getattr(s, 'start', 0))
            raw_dur = float(s.get('duration', 0)) if isinstance(s, dict) else float(getattr(s, 'duration', 0))
            text = raw_text.replace('\n', ' ').strip()
            if not text or (text.startswith('[') and text.endswith(']')):
                continue
            words = interpolate_words(text, round(raw_start, 2), round(raw_start + raw_dur, 2))
            raw_words.extend(words)

        sentences = build_sentences_from_words(raw_words)
        track_kind = "asr" if selected.is_generated else "standard"
        return sentences, selected.language_code, track_kind
    except Exception as e:
        print(f"    youtube_transcript_api notice: {e}")
        return None, None, None


def _parse_gemini_json(raw_text):
    if not raw_text or not isinstance(raw_text, str):
        return None
    cleaned = raw_text.strip()
    cleaned = re.sub(r'^```(?:json)?\s*', '', cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r'\s*```$', '', cleaned).strip()
    try:
        return json.loads(cleaned)
    except Exception:
        m = re.search(r'(\{[\s\S]*\}|\[[\s\S]*\])', cleaned)
        if m:
            try:
                return json.loads(m.group(1))
            except Exception:
                return None
    return None


def extract_with_gemini(vid, preferred_lang=None, video_title=""):
    print(f"--> [Tier 4 AI Fallback] Transcribing via Gemini multimodal video API for {vid}...")
    api_key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if not api_key:
        print("    [Gemini] GEMINI_API_KEY is not set; skipping AI fallback.")
        return None, None, None

    lang_hint = f" Preferred/expected language hint: {preferred_lang}." if preferred_lang else ""
    title_hint = f" Video title: '{video_title}'." if video_title else ""
    prompt = (
        "You are an expert multilingual subtitle transcriber for language learning.\n"
        "Transcribe ALL spoken dialogue in this YouTube video in its EXACT ORIGINAL SPOKEN LANGUAGE.\n"
        "DO NOT translate into another language. Keep the transcription verbatim in the original spoken language.\n"
        f"{lang_hint}{title_hint}\n"
        "Break the dialogue into natural chronological sentences or short phrases (excluding silent intro markers like '...').\n"
        'Respond with ONLY valid JSON matching this exact schema:\n'
        '{"language": "<ISO-639-1 code e.g. fr, en, es, ar>", '
        '"segments": [{"start": 0.0, "end": 4.2, "text": "Spoken sentence here."}]}'
    )

    models_to_try = ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-2.5-flash"]
    retry_delays = [2, 5]
    payload = {
        "contents": [{
            "parts": [
                {
                    "fileData": {
                        "fileUri": f"https://www.youtube.com/watch?v={vid}",
                        "mimeType": "video/*"
                    }
                },
                {"text": prompt}
            ]
        }],
        "generationConfig": {
            "temperature": 0.1,
            "maxOutputTokens": 65536,
            "responseMimeType": "application/json"
        }
    }
    body_bytes = json.dumps(payload).encode("utf-8")

    for model in models_to_try:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
        for attempt in range(len(retry_delays) + 1):
            try:
                req = urllib.request.Request(
                    url,
                    data=body_bytes,
                    headers={"Content-Type": "application/json"}
                )
                with urllib.request.urlopen(req, timeout=90) as resp:
                    data = json.loads(resp.read().decode("utf-8"))

                raw_output = (
                    data.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                )
                parsed = _parse_gemini_json(raw_output)
                if not parsed:
                    print(f"    [Gemini:{model}] Could not parse JSON response.")
                    break

                detected_lang = preferred_lang or "en"
                if isinstance(parsed, dict):
                    raw_lang = str(parsed.get("language") or "").strip().lower()
                    if re.match(r'^[a-z]{2,3}(-[a-z0-9]+)?$', raw_lang):
                        detected_lang = raw_lang.split('-')[0]
                    segments = parsed.get("segments", [])
                elif isinstance(parsed, list):
                    segments = parsed
                else:
                    segments = []

                if not isinstance(segments, list) or not segments:
                    print(f"    [Gemini:{model}] Returned 0 segments.")
                    break

                sentences = []
                for idx, item in enumerate(segments):
                    if not isinstance(item, dict):
                        continue
                    text = str(item.get("text") or "").strip()
                    if not text or re.fullmatch(r'[.\s…\-]+', text):
                        continue
                    if (text.startswith('[') and text.endswith(']')) or (text.startswith('(') and text.endswith(')')):
                        continue
                    try:
                        start = round(max(0.0, float(item.get("start", 0))), 2)
                    except Exception:
                        start = round(idx * 4.0, 2)
                    try:
                        end = round(float(item.get("end", start + 3.0)), 2)
                    except Exception:
                        end = round(start + 3.0, 2)

                    if sentences and start < sentences[-1]["end"]:
                        start = sentences[-1]["end"]
                    end = max(end, round(start + 0.5, 2))

                    words = interpolate_words(text, start, end)
                    if not words:
                        continue
                    sentences.append({
                        "id": f"cue-{len(sentences) + 1}",
                        "start": start,
                        "end": max(end, words[-1]["end"]),
                        "text": text,
                        "words": words
                    })

                if sentences:
                    print(f"    ✓ Successfully transcribed {len(sentences)} sentences via Gemini [{model}] (lang: {detected_lang})")
                    return sentences, detected_lang, "ai_gemini"
                break

            except urllib.error.HTTPError as e:
                err_preview = e.read().decode("utf-8", errors="ignore")[:200]
                print(f"    [Gemini:{model}] HTTP {e.code} (attempt {attempt + 1}/{len(retry_delays) + 1}): {err_preview}")
                if e.code in (429, 503) and attempt < len(retry_delays):
                    delay = retry_delays[attempt]
                    print(f"    [Gemini:{model}] Transient HTTP {e.code}; retrying in {delay}s...")
                    time.sleep(delay)
                    continue
                break
            except Exception as e:
                err_str = str(e).replace(api_key, "***") if api_key else str(e)
                print(f"    [Gemini:{model}] notice: {err_str}")
                break

    return None, None, None


def extract_video(vid, preferred_lang=None, output_dir="public/transcripts"):
    os.makedirs(output_dir, exist_ok=True)
    out_file = os.path.join(output_dir, f"{vid}.json")

    # 0. Check video title via oEmbed to aid language selection
    video_title = ""
    try:
        o_url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={vid}&format=json"
        req = urllib.request.Request(o_url, headers={"User-Agent": "Mozilla/5.0"})
        with _open_url(req, timeout=5) as r:
            t_data = json.loads(r.read().decode('utf-8'))
            video_title = t_data.get('title', '')
    except Exception:
        pass

    print(f"--> Extracting transcript for YouTube ID: {vid} (title: '{video_title}', preferred: {preferred_lang})")

    sentences = None
    lang_code = preferred_lang or "en"
    track_kind = "standard"

    # Engine 1: Native Mobile/Web InnerTube API (let audioTracks[defaultAudioTrackIndex] take priority over title heuristics)
    it_sentences, it_lang, it_kind, effective_title = extract_with_innertube(vid, preferred_lang, video_title)
    if effective_title and not video_title:
        video_title = effective_title
    if it_sentences and len(it_sentences) > 0:
        sentences = it_sentences
        lang_code = it_lang or lang_code
        track_kind = it_kind or track_kind

    fallback_lang = preferred_lang or detect_lang_from_title(video_title)

    # Engine 2: Hardened yt-dlp (uses modern defaults + local bgutil-ytdlp-pot-provider if running)
    if not sentences or len(sentences) == 0:
        ytdlp_sentences, ytdlp_lang = extract_with_ytdlp(vid, fallback_lang)
        if ytdlp_sentences and len(ytdlp_sentences) > 0:
            sentences = ytdlp_sentences
            lang_code = ytdlp_lang or lang_code
            track_kind = "timedtext_json3"

    # Engine 3: youtube_transcript_api (fallback for residential / proxies)
    if not sentences or len(sentences) == 0:
        ytta_sentences, ytta_lang, ytta_kind = extract_with_youtube_transcript_api(vid, fallback_lang)
        if ytta_sentences and len(ytta_sentences) > 0:
            sentences = ytta_sentences
            lang_code = ytta_lang or lang_code
            track_kind = ytta_kind or track_kind

    # Engine 4: Gemini multimodal YouTube video transcription fallback
    if not sentences or len(sentences) == 0:
        ai_sentences, ai_lang, ai_kind = extract_with_gemini(vid, fallback_lang, video_title)
        if ai_sentences and len(ai_sentences) > 0:
            sentences = ai_sentences
            lang_code = ai_lang or lang_code
            track_kind = ai_kind or "ai_gemini"

    if sentences and len(sentences) > 0:
        output_data = {
            "ok": True,
            "videoId": vid,
            "title": video_title,
            "language": lang_code,
            "trackKind": track_kind,
            "subtitles": sentences
        }
        with open(out_file, "w", encoding="utf-8") as f:
            json.dump(output_data, f, ensure_ascii=False, indent=2)
        if os.path.isfile(out_file) and os.path.getsize(out_file) > 0:
            print(f"✓ Successfully generated {out_file} with {len(sentences)} sentences (lang: {lang_code}, kind: {track_kind}).")
            return True

    print(f"❌ Failed to extract subtitles for {vid} across all 4 engines (InnerTube, yt-dlp, youtube_transcript_api, Gemini).")
    return False


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python extract_transcript.py <videoId> [preferredLang]")
        sys.exit(1)

    videoId = sys.argv[1].strip()
    pref_lang = sys.argv[2].strip() if len(sys.argv) > 2 else None
    success = extract_video(videoId, pref_lang)
    sys.exit(0 if success else 1)
