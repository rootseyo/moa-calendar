import json, subprocess, sys, os
D = sys.argv[1]; os.chdir(D)
tl = json.load(open('timeline.json')); fr = tl['frames']; t0 = fr[0]
marks = [(m['name'], m['t'] - t0) for m in tl['marks']]
end = marks[-1][1]
# 1) footage from screencast frames with their real durations
with open('frames.txt', 'w') as f:
    for i, t in enumerate(fr):
        nxt = fr[i + 1] if i + 1 < len(fr) else t + 0.05
        f.write(f"file 'frames/f{i:05d}.jpg'\nduration {max(nxt - t, 0.001):.4f}\n")
    f.write(f"file 'frames/f{len(fr)-1:05d}.jpg'\n")
run = lambda *a: subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', *a], check=True)
run('-f', 'concat', '-safe', '0', '-i', 'frames.txt', '-vf', f'fps=30,scale=864:1536:flags=lanczos,trim=0:{end:.2f},setpts=PTS-STARTPTS', '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', 'app.mp4')
# 2) main section: background + app + phone frame + timed captions
caps = [(n, (0 if i == 0 else t), marks[i + 1][1]) for i, (n, t) in enumerate(marks[:-1])]
inputs = ['-f', 'lavfi', '-i', f'color=c=0xeef2ea:s=1080x1920:r=30:d={end:.2f}', '-i', 'app.mp4', '-i', 'frame.png']
for n, s, e in caps: inputs += ['-loop', '1', '-t', f'{e - s:.2f}', '-i', f'cap-{n}.png']
g = ['[0][1]overlay=108:270[v0]', '[v0][2]overlay=0:0[v1]']
last = 'v1'
for k, (n, s, e) in enumerate(caps):
    d = e - s
    g.append(f'[{k+3}]format=rgba,fade=in:st=0:d=0.25:alpha=1,fade=out:st={d-0.25:.2f}:d=0.25:alpha=1,setpts=PTS-STARTPTS+{s:.2f}/TB[c{k}]')
    g.append(f'[{last}][c{k}]overlay=0:0:eof_action=pass[v{k+2}]'); last = f'v{k+2}'
run(*inputs, '-filter_complex', ';'.join(g), '-map', f'[{last}]', '-t', f'{end:.2f}', '-r', '30', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', 'main.mp4')
# 3) intro + main + outro with crossfades, plus a silent audio track for platform compatibility
I, O, X = 2.5, 3.4, 0.4
run('-loop', '1', '-t', str(I), '-r', '30', '-i', 'intro.png', '-i', 'main.mp4', '-loop', '1', '-t', str(O), '-r', '30', '-i', 'outro.png',
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-filter_complex', f'[0]fps=30,format=yuv420p,setsar=1,settb=1/30[a];[1]fps=30,format=yuv420p,setsar=1,settb=1/30[b];[2]fps=30,format=yuv420p,setsar=1,settb=1/30[c];'
    f'[a][b]xfade=transition=fade:duration={X}:offset={I-X}[ab];[ab][c]xfade=transition=fade:duration={X}:offset={I+end-2*X:.2f}[v]',
    '-map', '[v]', '-map', '3:a', '-shortest', '-c:v', 'libx264', '-profile:v', 'high', '-crf', '18', '-preset', 'slow', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', 'moa-promo-shorts.mp4')
print('total', round(I + end + O - 2 * X, 2), 's; captions:', [(n, round(s, 1), round(e, 1)) for n, s, e in caps])
