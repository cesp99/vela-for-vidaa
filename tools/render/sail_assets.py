# Turns the Blender renders into the files the Sail look ships.
import numpy as np, subprocess, sys, os, pathlib
from PIL import Image, ImageFilter
ROOT=pathlib.Path(__file__).resolve().parents[2]
WORK=os.environ.get('VELA_RENDER_DIR','/tmp/vela-render')
R=WORK+'/final/'; T=WORK+'/raw/'; OUT=str(ROOT/'src/assets/sail')+'/'
os.makedirs(T,exist_ok=True)
W,H=1952,1098; rng=np.random.default_rng(7)
def load(name,size):
    ppm=T+name+'.ppm'
    subprocess.run(['magick',R+name+'.png','-filter','Lanczos','-resize',f'{size[0]}x{size[1]}!','-depth','16',ppm],check=True)
    b=open(ppm,'rb').read(); parts=b.split(b'\n',3); w,h=map(int,parts[1].split())
    return np.frombuffer(parts[3],dtype='>u2',count=w*h*3).reshape(h,w,3).astype(np.float32)/65535
def smooth(a,b,x): t=np.clip((x-a)/(b-a),0,1); return t*t*(3-2*t)
# a graduated filter, like the one on a lens: hold the sky back for the clock,
# and the near water back for the tiles
yy=np.linspace(0,1,H)[:,None,None]
G={'night':(0.80,0.80,1.10),'dusk':(0.60,0.72,1.0),'day':(0.62,0.66,1.0),'dawn':(0.62,0.68,1.0)}
def grade(img,y,light):
    top,bot,gain=G[light]
    m=(top+(1-top)*smooth(0.0,0.40,y))*(1-(1-bot)*smooth(0.47,0.80,y))
    x=np.clip(img*m*gain,0,1)
    return x
def save(arr,path,q,grain=0.0,alpha=None):
    a=arr+rng.normal(0,grain/255,arr.shape[:2])[...,None] if grain else arr
    a=np.clip(a*255+rng.random(arr.shape)-0.5,0,255).round().astype(np.uint8)
    im=Image.fromarray(a,'RGB')
    if alpha is not None: im.putalpha(Image.fromarray(np.clip(alpha*255,0,255).round().astype(np.uint8),'L'))
    im.save(path,'WEBP',quality=q,method=6)
light=sys.argv[1]
sea=grade(load('sea-'+light,(W,H)),yy,light)
a=np.clip((sea+rng.normal(0,1.1/255,sea.shape[:2])[...,None])*255+rng.random(sea.shape)-0.5,0,255).round().astype(np.uint8); im=Image.fromarray(a,'RGB')
im.save(OUT+f'sea-{light}.webp','WEBP',quality=90,method=6)
# boat: difference matte between the same frame with and without it
bw,bh=332,275
b0,b1=load('boat0-'+light,(bw,bh)),load('boat1-'+light,(bw,bh))
y=(0.25+0.25*np.linspace(0,1,bh))[:,None,None]
b0,b1=grade(b0,y,light),grade(b1,y,light)
edge=np.minimum.reduce([smooth(0,0.10,np.linspace(0,1,bw))[None,:].repeat(bh,0),smooth(0,0.10,1-np.linspace(0,1,bw))[None,:].repeat(bh,0),smooth(0,0.12,1-np.linspace(0,1,bh))[:,None].repeat(bw,1)])
m=load('boatmask',(bw,bh)); body=np.clip(m[...,:1],0,1); cloth=np.clip(m[...,1:2],0,1)
# cut the boat out by its own silhouette, then open the cloth toward paper white:
# the sail is the one bright thing in the picture
solid=np.clip((b1-(1-body)*b0)/np.maximum(body,0.05),0,1)
gain={'night':1.52,'dusk':1.30,'day':1.06,'dawn':1.16}[light]
solid=np.clip(solid*(1+(gain-1)*cloth/np.maximum(body,0.05)),0,0.955)
# below the hull there is no object, only light broken on the water: keep that
# as whatever faint veil turns the empty sea into the rendered one
up=(b1-b0)/np.maximum(1-b0,1e-4); dn=(b0-b1)/np.maximum(b0,1e-4)
veil=np.maximum(up,dn).max(axis=2,keepdims=True)*smooth(240,252,np.arange(bh))[:,None,None]
veil=np.clip((veil-0.02)/0.98,0,1)*edge[...,None]*(1-body)
vc=np.clip((b1-(1-veil)*b0)/np.maximum(veil,0.02),0,1)
a=body+veil; fg=(solid*body+vc*veil)/np.maximum(a,1e-3); a=a[...,0]
save(fg,OUT+f'boat-{light}.webp',94,alpha=a)
# glass: the same sea, blurred and held down to a near-black that still knows
# where the light is coming from
crop=sea[9:9+1080,16:16+1920]
g=Image.fromarray((np.clip(crop,0,1)*255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(46))
g=np.asarray(g).astype(np.float32)/255
lum=g.mean(axis=2,keepdims=True)
g=np.array([0.050,0.052,0.056])+(lum*0.15+g*0.85)*0.50
Image.fromarray((np.clip(g,0,1)*255).round().astype(np.uint8)).resize((160,90),Image.LANCZOS).save(OUT+f'glass-{light}.png','PNG',optimize=True)
print(light,'sky top',(sea[60,1700]*255).round(),'horizon',(sea[455,300]*255).round(),'glass',(g[700,300]*255).round(),'alpha max',a.max().round(2))
