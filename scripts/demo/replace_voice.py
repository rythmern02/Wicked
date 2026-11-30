"""Replace narration at natural neural pacing; reuse the verified screen recording."""
import asyncio, json, pathlib, subprocess, wave, shutil
import edge_tts
ROOT=pathlib.Path(__file__).resolve().parents[2]
OUT=ROOT/'out/demo'
FFMPEG='/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg'
timeline=json.loads((OUT/'timeline.json').read_text())
VOICE='en-US-AvaMultilingualNeural'
TEXT={
'intro': ["Your next trade deserves some privacy. Meet Wicked. Private execution, with rules you can actually verify.","Meet Wicked. Private execution, with rules you can actually verify. Your next trade deserves some privacy."],
'overview': ["Let me walk you through it. These are demo balances, but the cryptography comes straight from our real SDK.","These are demo balances. The cryptography is real. Let's walk through the complete reference lifecycle."],
'order': ["Let's buy two hundred and fifty lots. Set a limit. The SDK calculates our exact price and fee.","Buy two hundred and fifty lots. Set the limit here. The SDK calculates the price and fee."],
'seal': ["Now, seal it. Wicked creates a salted commitment and signs the exact settlement intent. The demo spending keys stay local.","Now, seal it. A salted commitment. A signed settlement intent. The demo spending keys stay local."],
'limit': ["What if the price misses our limit? Watch this. Settlement is disabled. Fix the price, and we're ready.","Watch what happens when the price misses our limit. Settlement is disabled. Fix it, and we're ready."],
'settle': ["Here's the full lifecycle. Admit two demo institutions. Check their credentials. Deposit both assets. Then match their signed intents and settle the trade atomically.","Two demo institutions are admitted. Credentials checked. Both assets deposited. Their signed intents are matched, and the trade settles atomically."],
'vault': ["See that? Two notes consumed. Five new notes created, including the treasury fee. The backing coins stay right where they are. Here are the actual commitments.","Two notes consumed. Five new notes created, including the treasury fee. The backing coins stay in place. These are the actual output commitments."],
'audit': ["Privacy still needs accountability. Encrypt the trade for a specific audit scope. Open it with a read-only key. Then check the record against the contract's authenticated journal.","Encrypt the trade for an audit scope. Open it with a read-only key. Then check the record against the authenticated contract journal."],
'omission': ["And if someone leaves a trade out? The journal doesn't match. That's the omission check passing. It's authenticated journal verification; scoped zero-knowledge completeness is still future work.","Leave a trade out, and the journal doesn't match. Omission detected. This is journal verification; scoped zero-knowledge completeness is still future work."],
'withdraw': ["Now let's take the proceeds out. The contract checks the signature and note ownership. Withdrawal completes, and the vault keeps its remaining change.","Let's withdraw the proceeds. Signature checked. Ownership verified. The payout completes in the simulator, and the vault preserves its remaining change."],
'rfq': ["Need another source of liquidity? Here are two signed, two-sided quotes. Makers see the pair and a size bucket, without the exact order. This is quote discovery only; funded execution remains gated.","Two makers return signed, two-sided quotes. Their envelope includes the pair and size bucket, without the exact order. This is discovery only. Funded RFQ execution remains gated."],
'sell': ["And selling? Same flow. Change the quantity, seal a fresh intent, and the SDK recalculates the commitment, fees, and proceeds.","And selling? Same flow. Change the quantity. Seal a fresh intent. The SDK recalculates the commitment, fees, and proceeds."],
'sdk': ["For builders, everything starts with the SDK. The README covers the integration. And the contract address shown here is clearly marked as a historical local deployment.","For builders, start with the SDK and its integration guide. The address here is a historical local deployment, not an active public contract."],
'evidence': ["Eighty-nine simulator tests. Ten real-proof devnet checks. That's the verified baseline. This preview uses simulation. Funded RFQ, external routing, and independent mainnet review remain gated.","The verified baseline: eighty-nine simulator tests and ten real-proof devnet checks. This preview is simulation. Funded RFQ and external routing remain gated."],
'outro': ["Explore the SDK. Try the lifecycle. Build with Wicked. Private execution. Verifiable rules. Move size in silence.","Explore the SDK. Try the lifecycle. Build with Wicked. Move size in silence."],
}
def length(p):
 return float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',str(p)],text=True).strip())
sem=asyncio.Semaphore(3)
async def synth(i,scene):
 async with sem:
  target=scene['duration']-.75
  for variant,text in enumerate(TEXT[scene['action']]):
   path=OUT/f'neural-{i:02}.mp3';events=[]
   # Natural pacing. No forced tempo acceleration or pitch shifting.
   for attempt in range(2):
    try:
     with path.open('wb') as audio:
      async for event in edge_tts.Communicate(text,VOICE,rate='+0%',boundary='WordBoundary').stream():
       if event['type']=='audio':audio.write(event['data'])
       elif event['type']=='WordBoundary':events.append({k:event[k] for k in ['offset','duration','text']})
     break
    except Exception:
     if attempt:raise
     await asyncio.sleep(1)
   duration=length(path)
   if duration<=target:break
  else:raise RuntimeError(f"{scene['action']} narration needs {duration:.2f}s, slot allows {target:.2f}s; shorten wording instead of accelerating.")
  wav=OUT/f'neural-{i:02}.wav'
  subprocess.run([FFMPEG,'-y','-v','error','-i',str(path),'-ar','48000','-ac','1',str(wav)],check=True)
  scene.update(text=text,speechDuration=duration,voice=VOICE,rate='+0%',words=events)
  print(f"{scene['action']}: {duration:.2f}s natural speech / {target:.2f}s available",flush=True)
async def main():
 await asyncio.gather(*(synth(i,scene) for i,scene in enumerate(timeline['scenes'])))
 duration=timeline['duration'];sr=48000;master=bytearray(int(duration*sr)*2);cues=[]
 def stamp(t):
  ms=round(t*1000);return f'{ms//3600000:02}:{ms//60000%60:02}:{ms//1000%60:02},{ms%1000:03}'
 for i,scene in enumerate(timeline['scenes']):
  start=scene['start']+.4
  with wave.open(str(OUT/f'neural-{i:02}.wav'),'rb') as f:data=f.readframes(f.getnframes())
  at=int(start*sr)*2
  if at+len(data)>len(master):raise RuntimeError('Voice exceeds final video')
  master[at:at+len(data)]=data
  group=[]
  def flush():
   if not group:return
   begin=start+group[0]['offset']/1e7
   finish=start+(group[-1]['offset']+group[-1]['duration'])/1e7
   text=' '.join(w['text'] for w in group)
   cues.append(f'{len(cues)+1}\n{stamp(begin)} --> {stamp(finish)}\n{text}\n')
  for word in scene['words']:
   group.append(word)
   if len(' '.join(w['text'] for w in group))>=52 or len(group)>=10:flush();group=[]
  flush()
 if not (OUT/'narration-original.wav').exists():shutil.copy2(OUT/'narration.wav',OUT/'narration-original.wav')
 if not (OUT/'timeline-original.json').exists():shutil.copy2(OUT/'timeline.json',OUT/'timeline-original.json')
 if not (OUT/'wicked-demo-original.mp4').exists():shutil.copy2(OUT/'wicked-demo.mp4',OUT/'wicked-demo-original.mp4')
 with wave.open(str(OUT/'narration.wav'),'wb') as f:
  f.setnchannels(1);f.setsampwidth(2);f.setframerate(sr);f.writeframes(master)
 timeline.update(voice=VOICE,voiceType='Neural synthetic female; natural rate; no tempo acceleration',revision=2)
 (OUT/'timeline.json').write_text(json.dumps(timeline,indent=2))
 (OUT/'captions.srt').write_text('\n'.join(cues))
 (ROOT/'scripts/demo/narration.md').write_text('# Wicked demo narration — neural revision\n\nVoice: Ava Multilingual Neural. Natural pace, no time compression.\n\n'+'\n\n'.join(f"## {s['title']}\n\n{s['text']}" for s in timeline['scenes'])+'\n')
 print('Neural replacement and word-timed captions ready.',flush=True)
asyncio.run(main())
