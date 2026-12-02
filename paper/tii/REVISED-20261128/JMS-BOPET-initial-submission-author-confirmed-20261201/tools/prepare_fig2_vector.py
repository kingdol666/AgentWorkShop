"""Build an all-vector print master of the author-selected Figure 2.

Usage: python -I prepare_fig2_vector.py Figure_2-original.drawio output_directory
Export the resulting Figure_2-vector.drawio with Draw.io desktop using:
  draw.io -x -f pdf --crop -b 0 -o Figure_2-vector.pdf Figure_2-vector.drawio
Use fit_fig2_print.py to normalize the PDF to the previous artwork box.
"""
from base64 import b64decode
from copy import deepcopy
from io import BytesIO
from pathlib import Path
import sys
from urllib.parse import quote, unquote
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image


out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
tree = ET.parse(sys.argv[1])
root = tree.find('./diagram/mxGraphModel/root')

# The source raster shows a three-card stack with exactly 8 graph units between layers.
# Materialize those layers because current Draw.io PDF export ignores multiple=1.
front = root.find("./mxCell[@id='V3WgUrU4zTD2wsaNuY4V-22']")
assert 'multiple=1;' in front.get('style')
front.set('style', front.get('style').replace('multiple=1;', ''))
index = list(root).index(front)
for layer, offset in enumerate((16, 8), start=1):
    duplicate = deepcopy(front)
    duplicate.set('id', front.get('id') + f'-backplate-{layer}')
    geom = duplicate.find('mxGeometry')
    geom.set('x', str(int(geom.get('x')) + offset))
    geom.set('y', str(int(geom.get('y')) - offset))
    root.insert(index, duplicate)
    index += 1

def svg(width,height,body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
            f'viewBox="0 0 {width} {height}">{"".join(body)}</svg>')

def asset(cell_id,name,text):
    cell = root.find(f"./mxCell[@id='{cell_id}']")
    styles=cell.get('style').split(';')
    key='image='
    replacement='image=data:image/svg+xml,'+quote(text,safe='')
    cell.set('style',';'.join(replacement if s.startswith(key) else s for s in styles))
    (out/f'Figure_2-{name}.svg').write_text(text, encoding='utf-8',newline='\n')
    return cell

left = [(14,14.3),(14,54.4),(14,94.8)]
mid = [(58.4,34.8),(58.4,75.6)]
right = [(102.8,14.3),(102.8,54.4),(102.8,94.8)]
icon = [
    f'<path d="M{x:.1f} {y:.1f}L{u:.1f} {v:.1f}" fill="none" stroke="#0A3B88" stroke-width="2.3"/>'
    for src,dst in [(left,mid),(mid,right)] for x,y in src for u,v in dst
] + [
    f'<circle cx="{x:.1f}" cy="{y:.1f}" r="9.5" fill="#FFFFFF" stroke="#0B397F" stroke-width="5.6"/>'
    for x,y in left+mid+right
]
asset('V3WgUrU4zTD2wsaNuY4V-11','harness-icon',svg(117,109,icon))

# Trace only the illustrative orange curve from the embedded source art. It is
# visibly labelled Schematic and represents no sample or experiment.
inset = root.find("./mxCell[@id='V3WgUrU4zTD2wsaNuY4V-82']")
style = next(s for s in inset.get('style').split(';') if s.startswith('image='))
raw = b64decode(unquote(style).split(',', 1)[1], validate=True)
image = np.asarray(Image.open(BytesIO(raw)).convert('RGB'))
assert image.shape == (190, 655, 3)
orange_mask = (image[:,:,0]>170)&(image[:,:,1]>30)&(image[:,:,1]<180)&(image[:,:,2]<90)
xs=np.arange(254,627,12)
xs = np.r_[252, xs, 626]
if xs[-2] == xs[-1]:
    xs=xs[:-1]
ys = [np.median(np.where(orange_mask[:,x])[0])+.5 for x in xs]
assert np.isfinite(ys).all(), ys

gradient = np.gradient(ys, xs)
path = f'M{xs[0]} {ys[0]:.1f}'
for x0,y0,m0,x1,y1,m1 in zip(xs,ys,gradient,xs[1:],ys[1:],gradient[1:]):
    dt=(x1-x0)/3
    path += f'C{x0+dt:.1f} {y0+m0*dt:.1f} {x1-dt:.1f} {y1-m1*dt:.1f} {x1:d} {y1:.1f}'

ink='#091535'
grid='#E4E6E8'
signals = [
    '<rect x="10" y="10" width="641" height="173" rx="8" fill="#FFFFFF"/>',
    '<path d="M10 51H230V182H17Q10 182 10 175Z" fill="#C9D9F1"/>',
    '<path d="M10 51H651M10 116.5H651M230 51V183" fill="none" stroke="'+ink+'" stroke-width="1.65"/>',
    '<rect x="10" y="10" width="641" height="173" rx="8" stroke="'+ink+'" stroke-width="2.15" fill="none"/>',
]
for top, bottom, middle in ((57,108,84),(124,172,151)):
    lines=''.join(f'M{x} {top}V{bottom}' for x in (283,316,349,375,405,438,471,505,537,570,604))
    horizontal = ''.join(f'M252 {y}H628' for y in (top+7,middle,bottom-5))
    signals.append(f'<path d="{lines}{horizontal}" fill="none" stroke="{grid}" stroke-width="1.1"/>')
    signals.append(f'<path d="M252 {top}V{bottom}H629" fill="none" stroke="#9E9E9F" stroke-width="1.4"/>')
signals += [
    '<path d="M252 102.5H352.5V84.5H506V65.5H627" fill="none" stroke="#0954B8" stroke-width="3.6"/>',
    f'<path d="{path}" fill="none" stroke="#F36307" stroke-width="4.1"/>',
]
signals_cell = asset('V3WgUrU4zTD2wsaNuY4V-82','signal-inset',svg(655,190,signals))
geom = signals_cell.find('mxGeometry')
gx,gy,gw,gh=(float(geom.get(k)) for k in ('x','y','width','height'))
ix=list(root).index(signals_cell)+1

# Keep the inset's type as native cells, consistent with the rest of the master.
for i,(value,x,y,w,h,font,style,alignment) in enumerate([
    ('Illustrative Signals',37,12,283,36,25,1,'left'),
    ('Schematic',498,10,140,38,25,2,'right'),
    ('Set Param Point',15,61,220,42,25,0,'center'),
    ('Detect Line',14,127,220,42,25,0,'center'),
],start=1):
    # Draw.io's geometry is in document pixels while x/y above are original asset pixels.
    node=ET.Element('mxCell',{
        'id':f'figure2-inset-label-{i}','parent':'1','value':value,'vertex':'1',
        'style':('text;html=1;whiteSpace=nowrap;strokeColor=none;fillColor=none;'
                 'fontFamily=Times New Roman;fontColor=#000000;verticalAlign=middle;'
                 f'lineHeight=100;fontSize={font};fontStyle={style};align={alignment};'),
    })
    ET.SubElement(node,'mxGeometry',{
        'as':'geometry','x':f'{gx+gw*x/655:.3f}','y':f'{gy+gh*y/190:.3f}',
        'width':f'{gw*w/655:.3f}','height':f'{gh*h/190:.3f}',
    })
    root.insert(ix,node)
    ix+=1

tree.write(out/'Figure_2-vector.drawio',encoding='utf-8')
