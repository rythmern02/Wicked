"""Render the recorded product, burned captions, local narration and original score."""
import json, pathlib, subprocess, re
ROOT=pathlib.Path(__file__).resolve().parents[2]
OUT=ROOT/'out'/'demo'
meta=json.loads((OUT/'capture.json').read_text())
ffmpeg='/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg'
duration=meta['duration']
ass='''[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,36,&H00EDF3F0,&H006BF3B6,&H00111410,&H90111410,-1,0,0,0,100,100,0.3,0,3,2,0,2,70,70,48,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
'''
for block in (OUT/'captions.srt').read_text().strip().split('\n\n'):
    lines=block.splitlines()
    if len(lines)<3: continue
    start,end=lines[1].split(' --> ')
    convert=lambda x: x[1:].replace(',','.')[:-1]
    text=' '.join(lines[2:]).replace('{','').replace('}','')
    ass+=f'Dialogue: 0,{convert(start)},{convert(end)},Default,,0,0,0,,{{\\fad(100,80)}}{text}\n'
(OUT/'captions.ass').write_text(ass)
vf=f"ass=filename='{OUT/'captions.ass'}',eq=contrast=1.015:saturation=1.025,unsharp=3:3:0.15:3:3:0,fade=t=in:st=0:d=0.35,fade=t=out:st={duration-.8}:d=0.8"
audio='[1:a]highpass=f=65,loudnorm=I=-16:TP=-1.5:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo,asplit=2[voice][side];[2:a]volume=0.65[bed];[bed][side]sidechaincompress=threshold=0.025:ratio=5:attack=25:release=450[ducked];[voice][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[audio]'
subprocess.run([ffmpeg,'-y','-hide_banner','-loglevel','warning','-ss',str(meta['leadSeconds']),'-i',str(OUT/'capture.webm'),'-i',str(OUT/'narration.wav'),'-i',str(OUT/'music.wav'),'-vf',vf,'-filter_complex',audio,'-map','0:v:0','-map','[audio]','-t',str(duration),'-c:v','libx264','-preset','fast','-crf','19','-pix_fmt','yuv420p','-r','30','-c:a','aac','-ar','48000','-ac','2','-b:a','192k','-movflags','+faststart',str(OUT/'wicked-demo.mp4')],check=True)
probe=subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration,size:stream=codec_name,width,height,sample_rate,channels','-of','json',str(OUT/'wicked-demo.mp4')],text=True)
(OUT/'video-info.json').write_text(probe)
print(probe)
