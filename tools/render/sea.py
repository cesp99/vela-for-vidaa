# One sail on a quiet sea. Usage: python -I sea.py out.png W H samples [preset]
import bpy, bmesh, math, sys, random
from mathutils import Vector
out, W, H, SPP = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
PRESET = sys.argv[5] if len(sys.argv) > 5 else 'dusk'
P = {
 'dawn':  dict(hor=(0.50,0.450,0.420), zen=(0.075,0.084,0.106), s=1.0, key=1.7, keyc=(1.0,0.86,0.74)),
 'day':   dict(hor=(0.56,0.60,0.65),   zen=(0.115,0.150,0.195), s=1.0, key=2.2, keyc=(1.0,0.98,0.95)),
 'dusk':  dict(hor=(0.34,0.365,0.41),  zen=(0.034,0.040,0.052), s=1.0, key=1.5, keyc=(1.0,0.92,0.82)),
 'night': dict(hor=(0.072,0.083,0.102),zen=(0.0055,0.0065,0.0095), s=1.0, key=0.85, keyc=(0.88,0.93,1.0)),
}[PRESET]

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
import os
sc.render.threads_mode='FIXED'; sc.render.threads=int(os.environ.get('THREADS','24'))
BOAT=os.environ.get('BOAT','1')=='1'; FX=float(os.environ.get('FX','0.685'))
if os.environ.get('BORDER'):
    a=[float(v) for v in os.environ['BORDER'].split(',')]
    sc.render.use_border=True; sc.render.use_crop_to_border=True
    sc.render.border_min_x,sc.render.border_max_x,sc.render.border_min_y,sc.render.border_max_y=a
sc.cycles.samples = SPP
sc.cycles.use_adaptive_sampling = True
sc.cycles.adaptive_threshold = 0.01
sc.cycles.use_denoising = True
sc.cycles.max_bounces = 6
sc.cycles.caustics_reflective = False
sc.cycles.caustics_refractive = False
sc.render.resolution_x, sc.render.resolution_y = W, H
sc.view_settings.view_transform = 'Standard'
sc.render.image_settings.file_format = 'PNG'
sc.render.image_settings.color_mode = 'RGB'
sc.render.image_settings.color_depth = '16'

# --- sky: haze at the horizon falling to a dark zenith -----------------------
w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
nt = w.node_tree; n = nt.nodes; l = nt.links
n.clear()
geo = n.new('ShaderNodeTexCoord'); sep = n.new('ShaderNodeSeparateXYZ')
l.new(geo.outputs['Generated'], sep.inputs[0])
ramp = n.new('ShaderNodeValToRGB'); cr = ramp.color_ramp; cr.interpolation = 'B_SPLINE'
def mix(a,b,t): return tuple(a[i]*(1-t)+b[i]*t for i in range(3)) + (1,)
cr.elements[0].position = 0.0; cr.elements[0].color = mix(P['hor'],P['zen'],0.0)
cr.elements[1].position = 1.0; cr.elements[1].color = mix(P['hor'],P['zen'],1.0)
for pos,t in ((0.02,0.06),(0.07,0.34),(0.16,0.66),(0.34,0.90)):
    e = cr.elements.new(pos); e.color = mix(P['hor'],P['zen'],t)
l.new(sep.outputs['Z'], ramp.inputs[0])
# faint high cloud structure, stretched along the horizon
mp = n.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (1.2,1.2,9.0)
l.new(geo.outputs['Generated'], mp.inputs[0])
noi = n.new('ShaderNodeTexNoise'); noi.inputs['Scale'].default_value = 2.2; noi.inputs['Detail'].default_value = 7; noi.inputs['Roughness'].default_value = 0.52
l.new(mp.outputs[0], noi.inputs['Vector'])
mr = n.new('ShaderNodeMapRange'); mr.inputs['From Min'].default_value=0.32; mr.inputs['From Max'].default_value=0.72; mr.inputs['To Min'].default_value=0.80; mr.inputs['To Max'].default_value=1.20
l.new(noi.outputs[0], mr.inputs['Value'])
mul = n.new('ShaderNodeVectorMath'); mul.operation='SCALE'
l.new(ramp.outputs[0], mul.inputs[0]); l.new(mr.outputs[0], mul.inputs['Scale'])
bg = n.new('ShaderNodeBackground'); bg.inputs['Strength'].default_value = P['s']
l.new(mul.outputs[0], bg.inputs[0])
wo = n.new('ShaderNodeOutputWorld'); l.new(bg.outputs[0], wo.inputs[0])

# --- camera ------------------------------------------------------------------
cam = bpy.data.cameras.new('c'); co = bpy.data.objects.new('c', cam); sc.collection.objects.link(co); sc.camera = co
co.location = (0,0,5.2); co.rotation_euler = (math.radians(90),0,0)
cam.lens = 70; cam.sensor_width = 36; cam.clip_end = 60000
# Horizon sits at 43% from the top without tilting (verticals stay vertical).
cam.shift_y = -(0.5-0.43) * (H/W)
PORTRAIT=os.environ.get('PORTRAIT')=='1'
if PORTRAIT:
    # the same sea held upright, for the phone: same angular scale, horizon at 38%
    cam.sensor_fit='HORIZONTAL'; cam.lens=120; cam.shift_y=-(0.5-0.38)*(H/W)

# --- water material ----------------------------------------------------------
wm = bpy.data.materials.new('water'); wm.use_nodes = True
nt = wm.node_tree; n = nt.nodes; l = nt.links; n.clear()
pr = n.new('ShaderNodeBsdfPrincipled')
pr.inputs['Base Color'].default_value = (0.0035,0.0055,0.008,1)
pr.inputs['Roughness'].default_value = 0.09
pr.inputs['IOR'].default_value = 1.333
tc = n.new('ShaderNodeNewGeometry')
def noise(scale, stretch):
    m = n.new('ShaderNodeMapping'); m.inputs['Scale'].default_value = stretch
    l.new(tc.outputs['Position'], m.inputs[0])
    t = n.new('ShaderNodeTexNoise'); t.inputs['Scale'].default_value = scale; t.inputs['Detail'].default_value = 8; t.inputs['Roughness'].default_value = 0.6
    l.new(m.outputs[0], t.inputs['Vector']); return t
r1 = noise(4.2,(1,1.25,1)); r2 = noise(0.16,(1,2.2,1))
b1 = n.new('ShaderNodeBump'); b1.inputs['Strength'].default_value = 0.10; b1.inputs['Distance'].default_value = 0.05
l.new(r1.outputs[0], b1.inputs['Height'])
b2 = n.new('ShaderNodeBump'); b2.inputs['Strength'].default_value = 0.22; b2.inputs['Distance'].default_value = 0.8
l.new(r2.outputs[0], b2.inputs['Height']); l.new(b1.outputs[0], b2.inputs['Normal'])
l.new(b2.outputs[0], pr.inputs['Normal'])
# aerial haze: dissolve distant water into the horizon colour
cd = n.new('ShaderNodeCameraData')
def mth(op,a,bv=None):
    m=n.new('ShaderNodeMath'); m.operation=op; l.new(a,m.inputs[0])
    if bv is not None: m.inputs[1].default_value=bv
    return m.outputs[0]
d_=mth('POWER',mth('DIVIDE',cd.outputs['View Distance'],1050.0),1.55)
e_=mth('EXPONENT',mth('MULTIPLY',d_,-1.0))
hz=n.new('ShaderNodeMath'); hz.operation='SUBTRACT'; hz.inputs[0].default_value=1.0; l.new(e_,hz.inputs[1])
em = n.new('ShaderNodeEmission'); em.inputs[0].default_value = tuple(c*0.93 for c in P['hor'])+(1,)
mx = n.new('ShaderNodeMixShader'); l.new(hz.outputs[0], mx.inputs[0]); l.new(pr.outputs[0], mx.inputs[1]); l.new(em.outputs[0], mx.inputs[2])
o = n.new('ShaderNodeOutputMaterial'); l.new(mx.outputs[0], o.inputs[0])

# --- near sea: a displaced ocean, repeated; far sea: a plane to the horizon ---
bpy.ops.mesh.primitive_plane_add(size=1); sea = bpy.context.object
om = sea.modifiers.new('o','OCEAN'); om.geometry_mode='GENERATE'
om.spatial_size = 160; om.resolution = 20; om.viewport_resolution = 20
om.repeat_x = 5; om.repeat_y = 9
om.wave_scale = 0.62; om.wave_scale_min = 0.02; om.choppiness = 0.75; om.wind_velocity = 6.2; om.wave_alignment = 0.35; om.wave_direction = math.radians(62); om.depth = 200; om.random_seed = 11; om.time = 3.1; om.damping = 0.4
sea.data.materials.append(wm)
bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get(); ev = sea.evaluated_get(dg)
bb = [Vector(c) for c in ev.bound_box]; minx=min(v.x for v in bb); maxx=max(v.x for v in bb); miny=min(v.y for v in bb); maxy=max(v.y for v in bb)
sea.location = (-(minx+maxx)/2, 4-miny, 0)
print('sea extents', minx,maxx,miny,maxy)
end = 4 + (maxy-miny)
m = bpy.data.meshes.new('far'); S=40000
m.from_pydata([(-S,end-6,-0.12),(S,end-6,-0.12),(S,S,-0.12),(-S,S,-0.12)],[],[(0,1,2,3)]); far = bpy.data.objects.new('far',m); sc.collection.objects.link(far); m.materials.append(wm)
for p in sea.data.polygons: p.use_smooth = True

# --- the boat: mainsail + jib, dark hull --------------------------------------
def mat(name, col, rough=0.6, emis=0.0, trans=0.0):
    a = bpy.data.materials.new(name); a.use_nodes=True; b=a.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=(*col,1); b.inputs['Roughness'].default_value=rough
    if emis: b.inputs['Emission Color'].default_value=(*col,1); b.inputs['Emission Strength'].default_value=emis
    return a
sailm = mat('sail',(0.92,0.91,0.88),0.8, emis=0.30*max(P['hor']))
hullm = mat('hull',(0.012,0.014,0.018),0.35)
def sail(name, tack, clew, head, belly, roach=0.0, seg=22):
    # triangular cloth with a gentle belly and curved leech
    vs=[]; fs=[]
    T,C,Hd = Vector(tack),Vector(clew),Vector(head)
    for i in range(seg+1):
        v=i/seg
        a=T.lerp(Hd,v); b=C.lerp(Hd,v)
        b = b + (C-T)*roach*math.sin(math.pi*v)
        for j in range(seg+1):
            u=j/seg; p=a.lerp(b,u)
            p.y += belly*math.sin(math.pi*u)*math.sin(math.pi*min(1,v*0.92+0.08))
            vs.append(p)
    for i in range(seg):
        for j in range(seg):
            a=i*(seg+1)+j; fs.append((a,a+1,a+seg+2,a+seg+1))
    me=bpy.data.meshes.new(name); me.from_pydata(vs,[],fs); ob=bpy.data.objects.new(name,me); me.materials.append(sailm)
    for p in me.polygons: p.use_smooth=True
    return ob
parts=[]
parts.append(sail('main',(0.15,0,1.75),(-4.3,0,1.95),(-0.05,0,14.4),0.55,roach=0.10))
parts.append(sail('jib',(4.2,0,1.25),(0.55,0,1.7),(0.25,0,12.2),0.45,roach=-0.05))
# hull as a lofted sliver
vs=[];fs=[];N=26
for i in range(N+1):
    t=i/N; x=-5.1+10.2*t; b=1.45*math.sin(math.pi*min(1,t*0.93+0.09))**0.7*(1 if t<0.6 else max(0.0,1-((t-0.6)/0.4)**2)); sheer=1.05+0.42*(t-0.35)**2*2.2
    for (y,z) in ((-b,sheer),(-b*0.72,0.0),(0,-0.45),(b*0.72,0.0),(b,sheer)): vs.append((x,y,z))
for i in range(N):
    for j in range(4):
        a=i*5+j; fs.append((a,a+1,a+6,a+5))
    a=i*5; fs.append((a+4,a,a+5,a+9))
me=bpy.data.meshes.new('hull'); me.from_pydata(vs,[],fs); hull=bpy.data.objects.new('hull',me); me.materials.append(hullm); parts.append(hull)
def cyl(p0,p1,r):
    p0,p1=Vector(p0),Vector(p1); d=p1-p0
    bpy.ops.mesh.primitive_cylinder_add(radius=r,depth=d.length,location=(p0+p1)/2,vertices=16); c=bpy.context.object
    c.rotation_mode='QUATERNION'; c.rotation_quaternion=Vector((0,0,1)).rotation_difference(d); c.data.materials.append(hullm); return c
parts.append(cyl((0.18,0,0.8),(0.0,0,14.9),0.075)); parts.append(cyl((0.15,0,1.7),(-4.6,0,1.88),0.07))
emp=bpy.data.objects.new('boat',None); sc.collection.objects.link(emp)
for p in parts:
    if p.name not in sc.collection.all_objects: sc.collection.objects.link(p)
    p.parent=emp
D=190.0 if PORTRAIT else 330.0
# screen x fraction -> world x at distance D
fx=FX; emp.location=((fx-0.5)*36/cam.lens*D, D, 0.05); emp.rotation_euler=(math.radians(0),math.radians(-5.5),math.radians(-14))

# low key light raking the sail from the left
sun=bpy.data.lights.new('sun','SUN'); sun.energy=P['key']; sun.color=P['keyc']; sun.angle=math.radians(6)
so=bpy.data.objects.new('sun',sun); sc.collection.objects.link(so); so.rotation_euler=(math.radians(66),0,math.radians(-52))
if not BOAT:
    for p in parts: p.hide_render=True
if os.environ.get('MASK')=='1':
    # A true cut-out: red = the whole boat, green = cloth only, everything else black.
    def flat(name,rgb):
        m=bpy.data.materials.new(name); m.use_nodes=True; t=m.node_tree; t.nodes.clear()
        e=t.nodes.new('ShaderNodeEmission'); e.inputs[0].default_value=(*rgb,1); o=t.nodes.new('ShaderNodeOutputMaterial'); t.links.new(e.outputs[0],o.inputs[0]); return m
    blk,red,yel=flat('blk',(0,0,0)),flat('red',(1,0,0)),flat('yel',(1,1,0))
    for ob in (sea,far): ob.data.materials.clear(); ob.data.materials.append(blk)
    for ob in parts: cloth=ob.name.startswith(('main','jib')); ob.data.materials.clear(); ob.data.materials.append(yel if cloth else red)
    bg.inputs['Strength'].default_value=0; sun.energy=0
    sc.cycles.use_denoising=False; sc.view_settings.view_transform='Raw'
sc.render.filepath=out
bpy.ops.render.render(write_still=True)
