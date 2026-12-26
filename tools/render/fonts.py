import json, os
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
import pathlib
ROOT=pathlib.Path(__file__).resolve().parents[2]
DL=os.environ.get('VELA_FONT_DIR','/tmp/vela-fonts/')   # unpacked @fontsource packages
OUT=str(ROOT/'src/assets/fonts')+'/'
TEXT=''.join(chr(c) for c in range(32,127))+'àèéìíòóùúÀÈÉÌÒÙäöüÄÖÜß·–—’‘“”…°×•'
def sub(src,dst,limits=None):
    f=TTFont(src)
    o=subset.Options(); o.flavor='woff2'; o.layout_features=['kern','liga','calt','tnum','lnum','ccmp','locl','mark','ss01','cv11','case','zero']; o.notdef_outline=True; o.hinting=False
    s=subset.Subsetter(o); s.populate(text=TEXT); s.subset(f)
    if limits: f=instancer.instantiateVariableFont(f,limits)
    f.flavor='woff2'; f.save(OUT+dst); print(dst, os.path.getsize(OUT+dst))
sub(DL+'_fontsource-variable_inter/package/files/inter-latin-standard-normal.woff2','inter.woff2',{'wght':(400,700)})
sub(DL+'_fontsource-variable_instrument-sans/package/files/instrument-sans-latin-standard-normal.woff2','instrument-sans.woff2',{'wdth':100,'wght':(400,600)})
for w in (500,600): sub(DL+f'_fontsource_barlow-semi-condensed/package/files/barlow-semi-condensed-latin-{w}-normal.woff2',f'barlow-sc-{w}.woff2')
# giant numerals as outlines
f=TTFont(DL+'_fontsource-variable_bodoni-moda/package/files/bodoni-moda-latin-standard-normal.woff2')
print({a.axisTag:(a.minValue,a.defaultValue,a.maxValue) for a in f['fvar'].axes})
f=instancer.instantiateVariableFont(f,{'opsz':96,'wght':470}); gs=f.getGlyphSet(); cm=f.getBestCmap(); upm=f['head'].unitsPerEm
b0=BoundsPen(gs); gs[cm[ord('0')]].draw(b0); print('zero bounds',b0.bounds,'upm',upm)
res={}
for ch in '0123456789':
    g=gs[cm[ord(ch)]]; b=BoundsPen(gs); g.draw(b); x0,y0,x1,y1=b.bounds
    p=SVGPathPen(gs, ntos=lambda v:('%.1f'%v).rstrip('0').rstrip('.')); g.draw(TransformPen(p,(1000/700*700/upm*1,0,0,-1000/upm,-x0*1000/upm,0)))
    res[ch]=dict(d=p.getCommands(),w=round((x1-x0)*1000/upm,1),top=round(y1*1000/upm,1),bottom=round(y0*1000/upm,1))
    print(ch,res[ch]['w'],res[ch]['top'],res[ch]['bottom'],len(res[ch]['d']))
json.dump(res,open('digits.json','w'))   # pasted into src/looks/channels/digits.ts
