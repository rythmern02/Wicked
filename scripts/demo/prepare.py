"""Prepare local speech, an original ambient score, captions and capture timing."""
import json, pathlib, subprocess, wave, math, sys
import numpy as np
ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT/'out'/'demo'
OUT.mkdir(parents=True,exist_ok=True)
SCENES = [
('intro','Move size in silence.','Your market thesis should not become everybody else\'s trading signal. Meet Wicked: private execution with verifiable rules, built on Midnight.'),
('overview','A workspace for private execution.','This is the Wicked workspace. The balances and prices are synthetic. The cryptography is real, and the lifecycle runs through the actual compiled contract simulator.'),
('order','Set the trade. Keep the intent private.','Let\'s buy two hundred and fifty lots of tokenized equity. We choose a limit price. The reference midpoint stays fixed, and fees are calculated by the Wicked SDK.'),
('seal','A commitment, not an exposed order.','Seal the order. Wicked creates a fresh salted commitment and signs the exact settlement intent with Schnorr cryptography. Spending keys stay inside the local demonstration process.'),
('limit','The limit is a rule.','A limit below the midpoint cannot execute. The preview makes that visible and disables settlement. Change the limit, seal the updated order, and continue.'),
('settle','Two parties. One atomic transition.','Now run the reference lifecycle. Two synthetic institutions are admitted, credentials are checked, and both assets are deposited. The matcher pairs signed intents, and the compiled contract executes the settlement.'),
('vault','Five new notes. Zero backing transfers.','Two input notes are consumed. Four trader notes and a blinded treasury fee note are created. The backing coins do not move during the match. Inspect the actual output commitments in the vault.'),
('audit','Private records. Verifiable accounting.','Next, verify the audit export. The SDK encrypts the trade for an exact scope, decrypts it with the derived audit key, and checks its economic fields against the authenticated contract journal.'),
('omission','An omitted trade leaves evidence.','Now the integrity check: remove the trade from the disclosed log. The journal no longer matches. Omission detection passes. This is authenticated journal verification; scoped zero knowledge completeness remains future work.'),
('withdraw','Ownership checked at the exit.','Withdraw the simulated proceeds. The contract checks the owner\'s signature, note membership and spend marker. The payout executes in the simulator, and the remaining backing coin change is preserved.'),
('rfq','Quote discovery without the exact size.','For unmatched flow, explore blind quotes. Two synthetic makers sign two sided prices. Their request contains the pair, size bucket and protocol metadata. Exact size and direction stay outside that envelope. Funded RFQ execution is not enabled.'),
('sell','The same discipline on both sides.','Switch to sell, choose a new quantity, and seal another intent. The SDK recomputes the commitment, fee and expected proceeds. The interface follows the protocol\'s integer arithmetic.'),
('sdk','Built for builders.','The developer kit exposes the integration pattern and historical local contract address. The README covers accounts, notes, signed intents, providers, withdrawals and disclosure. These addresses are historical, not active public deployments.'),
('evidence','Evidence before mainnet.','The verified protocol baseline is eighty nine simulator tests and ten real proof devnet checks. This showcase itself submits no chain transaction. External routing, funded RFQ and independent mainnet review remain gated.'),
('outro','WICKED','A private execution foundation you can inspect, integrate and build on. Explore the SDK. Test the lifecycle. Wicked. Move size in silence.'),
]
rate=178
for i,(action,title,text) in enumerate(SCENES):
    (OUT/f'voice-{i:02}.txt').write_text(text)
    if '--reuse' in sys.argv:
        continue
    subprocess.run(['say','-v','Samantha','-r',str(rate),'-f',str(OUT/f'voice-{i:02}.txt'),'-o',str(OUT/f'voice-{i:02}.aiff')],check=True)
    subprocess.run(['/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg','-y','-v','error','-i',str(OUT/f'voice-{i:02}.aiff'),'-ar','48000','-ac','1',str(OUT/f'voice-{i:02}.wav')],check=True)
lengths=[]
for i in range(len(SCENES)):
    with wave.open(str(OUT/f'voice-{i:02}.wav'),'rb') as f: lengths.append(f.getnframes()/f.getframerate())
base=sum(lengths)+1.8*len(SCENES)
target=max(150,base)
if target>178:
    speed=sum(lengths)/(168-1.8*len(SCENES))
    for i in range(len(SCENES)):
        src=OUT/f'voice-{i:02}.wav'; temp=OUT/f'tempo-{i:02}.wav'
        subprocess.run(['/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg','-y','-v','error','-i',str(src),'-af',f'atempo={speed}',str(temp)],check=True)
        temp.replace(src)
    lengths=[]
    for i in range(len(SCENES)):
        with wave.open(str(OUT/f'voice-{i:02}.wav'),'rb') as f: lengths.append(f.getnframes()/f.getframerate())
    target=sum(lengths)+1.8*len(SCENES)
pad=(target-sum(lengths))/len(SCENES)
scenes=[];cursor=0
sr=48000
narration=np.zeros(int((target+1)*sr),dtype=np.float32)
caption_lines=[]
def stamp(seconds):
    ms=round(seconds*1000);return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}'
for i,(action,title,text) in enumerate(SCENES):
    duration=lengths[i]+pad
    scenes.append(dict(action=action,title=title,text=text,start=cursor,duration=duration,speechDuration=lengths[i]))
    with wave.open(str(OUT/f'voice-{i:02}.wav'),'rb') as f: audio=np.frombuffer(f.readframes(f.getnframes()),dtype='<i2').astype(np.float32)/32768
    start=int((cursor+.45)*sr);narration[start:start+len(audio)]+=audio
    words=text.split(); chunks=[];line=[]
    for word in words:
        line.append(word)
        if len(' '.join(line))>=62:chunks.append(' '.join(line));line=[]
    if line:chunks.append(' '.join(line))
    total=sum(len(x) for x in chunks);at=cursor+.45
    for chunk in chunks:
        length=lengths[i]*len(chunk)/total
        caption_lines.append(f'{len(caption_lines)+1}\n{stamp(at)} --> {stamp(at+length)}\n{chunk}\n');at+=length
    cursor+=duration
narration=narration[:int(target*sr)]
with wave.open(str(OUT/'narration.wav'),'wb') as f:
    f.setnchannels(1);f.setsampwidth(2);f.setframerate(sr);f.writeframes((np.clip(narration,-1,1)*32767).astype('<i2').tobytes())
# Original, deterministic ambient score: warm chord pads and a quiet pulse.
rng=np.random.default_rng(19)
with wave.open(str(OUT/'music.wav'),'wb') as f:
    f.setnchannels(2);f.setsampwidth(2);f.setframerate(sr)
    for start in range(0,int(target*sr),sr):
        count=min(sr,int(target*sr)-start);t=(np.arange(count)+start)/sr
        roots=np.array([110.,87.307,130.813,97.999])[((t//8).astype(int))%4]
        envelope=(1-np.exp(-(t%8)*1.2))*.75+.25
        left=sum(np.sin(2*np.pi*roots*ratio*t)/(j+2) for j,ratio in enumerate([1,1.5,2,2.3784]))*.045*envelope
        right=sum(np.sin(2*np.pi*roots*ratio*t+.12)/(j+2) for j,ratio in enumerate([1,1.5,2,2.3784]))*.045*envelope
        beat=(t%(60/88))/(60/88)
        pulse=np.sin(2*np.pi*55*t)*np.exp(-beat*14)*.018
        air=rng.normal(0,1,count)*np.exp(-beat*70)*.0014
        fade=np.minimum(1,t/3)*np.minimum(1,(target-t)/4)
        stereo=np.column_stack([(left+pulse+air)*fade,(right+pulse+air)*fade])
        f.writeframes((np.clip(stereo,-1,1)*32767).astype('<i2').tobytes())
(OUT/'captions.srt').write_text('\n'.join(caption_lines))
(OUT/'timeline.json').write_text(json.dumps(dict(duration=target,voice='macOS Samantha (synthetic adult female)',music='Original procedural ambient score',scenes=scenes),indent=2))
(ROOT/'scripts/demo/narration.md').write_text('# Wicked demo narration\n\n'+ '\n\n'.join(f'## {title}\n\n{text}' for _,title,text in SCENES)+'\n')
print(json.dumps(dict(duration=target,words=sum(len(t.split()) for _,_,t in SCENES),scenes=len(scenes))))
