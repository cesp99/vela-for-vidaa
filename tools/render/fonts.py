import os
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset
import pathlib
ROOT=pathlib.Path(__file__).resolve().parents[2]
DL=os.environ.get('VELA_FONT_DIR','/tmp/vela-fonts/')   # holds the unpacked @fontsource-variable/inter package
OUT=str(ROOT/'src/assets/fonts')+'/'
TEXT=''.join(chr(c) for c in range(32,127))+'àèéìíòóùúÀÈÉÌÒÙäöüÄÖÜß·–—’‘“”…°×•'
def sub(src,dst,limits=None):
    f=TTFont(src)
    o=subset.Options(); o.flavor='woff2'; o.layout_features=['kern','liga','calt','tnum','lnum','ccmp','locl','mark','ss01','cv11','case','zero']; o.notdef_outline=True; o.hinting=False
    s=subset.Subsetter(o); s.populate(text=TEXT); s.subset(f)
    if limits: f=instancer.instantiateVariableFont(f,limits)
    f.flavor='woff2'; f.save(OUT+dst); print(dst, os.path.getsize(OUT+dst))
sub(DL+'_fontsource-variable_inter/package/files/inter-latin-standard-normal.woff2','inter.woff2',{'wght':(400,700)})
