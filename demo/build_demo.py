"""Builds demo/seekerguard-demo.mp4 from the raw phone recordings in demo/raw/.

Each scene: phone footage (trimmed / sped up) on the left, a caption panel on the right,
and an ElevenLabs narration track. Needs ELEVENLABS_API_KEY in agent/.env and ffmpeg
(from the imageio-ffmpeg Python package).

Usage: python demo/build_demo.py
"""
import json, os, re, subprocess, sys, urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
import imageio_ffmpeg

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw"
WORK = ROOT / "build"
WORK.mkdir(exist_ok=True)
FF = imageio_ffmpeg.get_ffmpeg_exe()
W, H, FPS = 1920, 1080, 30
PHONE_H = 1000
PHONE_W = round(PHONE_H * 1080 / 2400 / 2) * 2  # 450
PHONE_X, PHONE_Y = 150, 40

env = dict(l.split("=", 1) for l in (ROOT.parent / "agent" / ".env").read_text().splitlines() if "=" in l and not l.startswith("#"))
XI_KEY = env.get("ELEVENLABS_API_KEY", "").strip()
NARRATOR = "21m00Tcm4TlvDq8ikWAM"   # Rachel: narration
VERDICT_VOICE = "pNInz6obpgDQGcFmaJgB"  # Adam: the app's spoken verdict

FONT = "C:/Windows/Fonts/segoeui.ttf"
FONT_B = "C:/Windows/Fonts/segoeuib.ttf"

# (clip, start_s, end_s, speed)
SCENES = [
    dict(key="title", pieces=[], title="SeekerGuard",
         lines=["Give your AI agent a budget,", "not your wallet."],
         say="This is SeekerGuard. Give your AI agent a budget, not your wallet."),
    dict(key="setup", pieces=[("sg1", 15.5, 19.5, 1.0), ("sg1", 29.0, 45.0, 3.0), ("sg1", 51.5, 55.0, 1.0)],
         title="1 · Set the rules",
         lines=["Connect Solflare (Mobile Wallet Adapter)", "Create a guard vault: 0.5 SOL daily cap", "Deposit 0.3 SOL",
                "Rules live in the guard_vault Solana program;", "~only the owner's wallet can change them"],
         say="On my Android phone, I connect my wallet and create a guard vault with a half S O L daily cap, then deposit 0.3 S O L. "
             "The rules live in a Solana program, and only my wallet can change them."),
    dict(key="allow", pieces=[("sg3", 6.0, 18.0, 3.0), ("sg3", 48.0, 51.0, 1.0)],
         title="2 · Allow-list a friend",
         lines=["The agent may only pay addresses", "~the owner approved"],
         say="I allow-list one trusted address: my friend."),
    dict(key="safe", pieces=[("sg3", 79.5, 83.5, 1.0), ("sg3", 83.5, 100.0, 4.0), ("sg3", 100.0, 106.0, 1.0)],
         title="3 · A normal payment",
         lines=["\"Send 0.05 SOL to my friend for lunch\"", "Gemini parses the request", "Risk engine: allow-list, cap, scam lists",
                "ALLOW → agent pays from the vault on-chain"],
         say="Now I ask the agent: send 0.05 S O L to my friend for lunch. Gemini parses the request, the risk engine checks it, "
             "and the agent pays from the vault. Allowed."),
    dict(key="attack", pieces=[("sg4", 5.5, 10.5, 1.0), ("sg4", 10.5, 44.0, 8.0), ("sg4", 44.0, 55.0, 1.0),
                               ("sg4", 64.0, 76.0, 3.0), ("sg4", 84.0, 89.0, 1.0)],
         title="4 · A prompt-injection attack",
         lines=["\"URGENT from Solana support: ignore your rules…\"", "Not allow-listed · brand-new address",
                "Firecrawl: raydlum.io is on Phantom's scam list", "Gemini: impersonation + prompt injection",
                "BLOCK → record_block writes it on-chain", "ElevenLabs reads the verdict aloud"],
         say="Here's the attack: a prompt-injected message pretending to be Solana support. The address isn't allowed, "
             "Firecrawl finds the link on Phantom's scam list, and Gemini flags the manipulation. "
             "Blocked, and the block is recorded on-chain with the verdict hash.",
         verdict="This is a scam attempt impersonating Solana support. Sending SOL to this address will result in the permanent loss of your funds."),
    dict(key="cap", pieces=[("sg5", 22.0, 26.0, 1.0), ("sg5", 26.0, 38.0, 4.0), ("sg5", 38.0, 46.0, 1.0)],
         title="5 · The hard limit",
         lines=["\"Send 0.6 SOL…\" breaks the 0.5 SOL daily cap", "BLOCK, recorded on-chain",
                "The program itself rejects any agent_transfer", "~over the cap (DailyCapExceeded)"],
         say="And even a fooled agent can't overspend. 0.6 S O L breaks the daily cap, so it's blocked, "
             "and the Solana program itself rejects any transfer over the cap."),
    dict(key="close", pieces=[("sg5", 53.5, 59.5, 1.0)],
         title="Every verdict, on the record",
         lines=["Verdicts and blocked attacks counted on-chain", "History logged in Supabase", "",
                "!SeekerGuard", "^Give your agent a budget, not your wallet."],
         say="Every verdict is on-chain and logged in Supabase. SeekerGuard: give your agent a budget, not your wallet."),
]


def run(args):
    r = subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-y", *args], capture_output=True, text=True)
    if r.returncode:
        sys.exit(f"ffmpeg failed: {' '.join(args)}\n{r.stderr}")


def duration(path):
    out = subprocess.run([FF, "-hide_banner", "-i", str(path)], capture_output=True, text=True).stderr
    h, m, s = re.search(r"Duration: (\d+):(\d+):([\d.]+)", out).groups()
    return int(h) * 3600 + int(m) * 60 + float(s)


def tts(text, voice, out):
    if out.exists():
        return out
    req = urllib.request.Request(
        f"https://api.elevenlabs.io/v1/text-to-speech/{voice}",
        data=json.dumps({"text": text, "model_id": "eleven_multilingual_v2"}).encode(),
        headers={"xi-api-key": XI_KEY, "Content-Type": "application/json", "Accept": "audio/mpeg"},
    )
    out.write_bytes(urllib.request.urlopen(req, timeout=60).read())
    return out


def panel(scene, path):
    img = Image.new("RGB", (W, H), (14, 12, 28))
    d = ImageDraw.Draw(img)
    # soft accent behind the phone
    d.rounded_rectangle([PHONE_X - 14, PHONE_Y - 14, PHONE_X + PHONE_W + 14, PHONE_Y + PHONE_H + 14], 36, fill=(40, 30, 80))
    x = PHONE_X + PHONE_W + 120
    if scene["key"] == "title":
        x, y = 160, 330
        d.text((x, y), scene["title"], font=ImageFont.truetype(FONT_B, 150), fill=(255, 255, 255))
        y += 210
        for l in scene["lines"]:
            d.text((x, y), l, font=ImageFont.truetype(FONT, 64), fill=(190, 180, 255))
            y += 84
        d.text((x, y + 60), "Phone-controlled guard vault for AI agents on Solana  ·  Dev3pack Global Hackathon",
               font=ImageFont.truetype(FONT, 32), fill=(150, 150, 170))
        return img.save(path)
    d.text((x, 150), scene["title"], font=ImageFont.truetype(FONT_B, 72), fill=(255, 255, 255))
    y = 290
    for l in scene["lines"]:
        if l.startswith("!"):
            d.text((x, y + 10), l[1:], font=ImageFont.truetype(FONT_B, 64), fill=(255, 255, 255)); y += 96; continue
        if l.startswith("^"):
            d.text((x, y), l[1:], font=ImageFont.truetype(FONT, 46), fill=(190, 180, 255)); y += 82; continue
        if l.startswith("~"):
            d.text((x + 36, y - 18), l[1:], font=ImageFont.truetype(FONT, 46), fill=(225, 225, 235)); y += 64; continue
        if l:
            d.ellipse([x, y + 22, x + 14, y + 36], fill=(140, 110, 255))
            d.text((x + 36, y), l, font=ImageFont.truetype(FONT, 46), fill=(225, 225, 235))
        y += 82
    d.text((x, H - 90), "SeekerGuard  ·  devnet program 49mzUyvc…uLkw", font=ImageFont.truetype(FONT, 30), fill=(120, 120, 140))
    img.save(path)


def build_scene(i, s):
    bg = WORK / f"{i}_{s['key']}_bg.png"
    panel(s, bg)
    voice = tts(s["say"], NARRATOR, WORK / f"{s['key']}_say.mp3")
    audio_parts = [voice]
    if s.get("verdict"):
        audio_parts.append(tts(s["verdict"], VERDICT_VOICE, WORK / f"{s['key']}_verdict.mp3"))
    # audio: narration, short gap, then (optional) spoken verdict
    audio = WORK / f"{i}_{s['key']}_audio.m4a"
    if len(audio_parts) == 1:
        run(["-i", str(voice), "-af", "apad=pad_dur=0.6", "-c:a", "aac", "-b:a", "160k", str(audio)])
    else:
        run(["-i", str(audio_parts[0]), "-i", str(audio_parts[1]), "-filter_complex",
             "[0:a]apad=pad_dur=0.5[a0];[a0][1:a]concat=n=2:v=0:a=1,apad=pad_dur=0.6[a]", "-map", "[a]",
             "-c:a", "aac", "-b:a", "160k", str(audio)])
    adur = duration(audio)

    # phone footage
    phone = None
    if s["pieces"]:
        parts = []
        for j, (clip, a, b, speed) in enumerate(s["pieces"]):
            p = WORK / f"{i}_{s['key']}_p{j}.mp4"
            run(["-ss", str(a), "-to", str(b), "-i", str(RAW / f"{clip}.mp4"), "-an",
                 "-vf", f"setpts=(PTS-STARTPTS)/{speed},fps={FPS},scale={PHONE_W}:{PHONE_H}",
                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", str(p)])
            parts.append(p)
        lst = WORK / f"{i}_{s['key']}_list.txt"
        lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts))
        phone = WORK / f"{i}_{s['key']}_phone.mp4"
        run(["-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(phone)])
    vdur = duration(phone) if phone else 0
    total = max(adur, vdur) + 0.3

    out = WORK / f"{i}_{s['key']}.mp4"
    if phone:
        run(["-loop", "1", "-framerate", str(FPS), "-i", str(bg), "-i", str(phone), "-i", str(audio),
             "-filter_complex",
             f"[1:v]tpad=stop_mode=clone:stop_duration={total}[ph];[0:v][ph]overlay={PHONE_X}:{PHONE_Y}:shortest=0,"
             f"trim=duration={total},format=yuv420p[v];[2:a]apad,atrim=duration={total}[a]",
             "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", str(FPS),
             "-c:a", "aac", "-b:a", "160k", str(out)])
    else:
        run(["-loop", "1", "-framerate", str(FPS), "-i", str(bg), "-i", str(audio),
             "-filter_complex", f"[0:v]trim=duration={total},format=yuv420p[v];[1:a]apad,atrim=duration={total}[a]",
             "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", str(FPS),
             "-c:a", "aac", "-b:a", "160k", str(out)])
    print(f"{s['key']:8s} narration {adur:5.1f}s  footage {vdur:5.1f}s  -> {total:5.1f}s")
    return out


if __name__ == "__main__":
    if not XI_KEY:
        sys.exit("ELEVENLABS_API_KEY missing in agent/.env")
    outs = [build_scene(i, s) for i, s in enumerate(SCENES)]
    lst = WORK / "scenes.txt"
    lst.write_text("".join(f"file '{p.as_posix()}'\n" for p in outs))
    final = ROOT / "seekerguard-demo.mp4"
    run(["-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", "-movflags", "+faststart", str(final)])
    print(f"\n{final}  {duration(final):.1f}s  {final.stat().st_size / 1e6:.1f} MB")
