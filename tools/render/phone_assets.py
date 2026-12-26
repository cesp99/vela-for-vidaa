# Turns the portrait renders into the phone remote's pictures.
# VELA_RENDER_DIR=... python -I phone_assets.py night|dusk|day|dawn
import numpy as np, subprocess, sys, os, pathlib
from PIL import Image
ROOT=pathlib.Path(__file__).resolve().parents[2]; WORK=os.environ.get('VELA_RENDER_DIR','/tmp/vela-render')
R=WORK+'/final/'; T=WORK+'/raw/'; OUT=str(ROOT/'src/assets/phone')+'/'; os.makedirs(T,exist_ok=True); os.makedirs(OUT,exist_ok=True)
W,H=1170,2532; X0,X1,Y0,Y1=0.20,0.80,0.25,0.50        # boat crop, as fractions of the frame from the top left
bw,bh=round(W*(X1-X0)),round(H*(Y1-Y0)); rng=np.random.default_rng(5); light=sys.argv[1]
def load(name,size):
    f=T+name+'.ppm'; subprocess.run(['magick',R+name+'.png','-filter','Lanczos','-resize',f'{size[0]}x{size[1]}!','-depth','16',f],check=True)
    b=open(f,'rb').read(); p=b.split(b'\n',3); w,h=map(int,p[1].split()); return np.frombuffer(p[3],dtype='>u2',count=w*h*3).reshape(h,w,3).astype(np.float32)/65535
def smooth(a,b,x): t=np.clip((x-a)/(b-a),0,1); return t*t*(3-2*t)
G={'night':(0.74,0.62,1.10),'dusk':(0.58,0.55,1.0),'day':(0.60,0.50,1.0),'dawn':(0.60,0.52,1.0)}
def grade(x,y): t,b,g=G[light]; return np.clip(x*g*(t+(1-t)*smooth(0,0.34,y))*(1-(1-b)*smooth(0.46,0.86,y)),0,1)
def save(a,path,q,alpha=None,grain=0.0):
    if grain: a=a+rng.normal(0,grain/255,a.shape[:2])[...,None]
    im=Image.fromarray(np.clip(a*255+rng.random(a.shape)-0.5,0,255).round().astype(np.uint8),'RGB')
    if alpha is not None: im.putalpha(Image.fromarray(np.clip(alpha*255,0,255).round().astype(np.uint8),'L'))
    im.save(path,'WEBP',quality=q,method=6); print(os.path.basename(path),im.size,os.path.getsize(path)//1024,'KB')
sea=grade(load('psea-'+light,(W,H)),np.linspace(0,1,H)[:,None,None]); save(sea,OUT+f'sea-{light}.webp',84,grain=1.0)
y=(Y0+(Y1-Y0)*np.linspace(0,1,bh))[:,None,None]
b0,b1,m=grade(load('pboat0-'+light,(bw,bh)),y),grade(load('pboat1-'+light,(bw,bh)),y),load('pboatmask',(bw,bh))
body,cloth=np.clip(m[...,:1],0,1),np.clip(m[...,1:2],0,1); rows=np.where(body[...,0].max(axis=1)>0.5)[0]; cols=np.where(body[...,0].max(axis=0)>0.5)[0]; foot=rows.max()
solid=np.clip((b1-(1-body)*b0)/np.maximum(body,0.05),0,1); gain={'night':1.52,'dusk':1.30,'day':1.06,'dawn':1.16}[light]
solid=np.clip(solid*(1+(gain-1)*cloth/np.maximum(body,0.05)),0,0.955)
up=(b1-b0)/np.maximum(1-b0,1e-4); dn=(b0-b1)/np.maximum(b0,1e-4); r=np.arange(bh); c=np.linspace(0,1,bw)
edge=(smooth(0,0.12,c)*smooth(0,0.12,1-c))[None,:]*smooth(0,0.10,1-r/(bh-1))[:,None]
veil=np.maximum(up,dn).max(axis=2,keepdims=True)*smooth(foot-14,foot-2,r)[:,None,None]; veil=np.clip((veil-0.02)/0.98,0,1)*edge[...,None]*(1-body)
vc=np.clip((b1-(1-veil)*b0)/np.maximum(veil,0.02),0,1); a=body+veil; fg=(solid*body+vc*veil)/np.maximum(a,1e-3); save(fg,OUT+f'boat-{light}.webp',92,alpha=a[...,0])
print('sprite at',X0,Y0,'size',bw,bh,'| hull rows',rows.min(),foot,'cols',cols.min(),cols.max())
