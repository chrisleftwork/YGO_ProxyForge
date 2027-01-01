// All masks are immutable, row-major 8-bit planes at the original resolution.
// Only a new stroke's scratch plane is writable. History shares untouched planes.
function timeline(first, n) {
  const states = [first]
  let at = 0
  const depth = Math.max(3, Math.min(60, Math.floor(48000000 / n)))
  return {
    get value() { return states[at] },
    get canUndo() { return at > 0 },
    get canRedo() { return at + 1 < states.length },
    push(value) {
      states.splice(++at, Infinity, value)
      if (at > depth) { states.shift(); at-- }
    },
    move(direction) {
      if (!states[at + direction]) return false
      at += direction
      return true
    }
  }
}

function clipped(plane, region) {
  if (!region) return plane
  let result = plane
  for (let i = 0; i < result.length; i++) {
    if (region[i] || !plane[i]) continue
    if (result === plane) result = plane.slice()
    result[i] = 0
  }
  return result
}

const occupancy = new WeakMap()
function marked(plane) {
  if (!plane) return false
  if (!occupancy.has(plane)) occupancy.set(plane, plane.some(Boolean))
  return occupancy.get(plane)
}

const EMPTY = new Uint8Array(0)

function combine(a, b) {
  if (!b) return a
  const result = a.slice()
  for (let i = 0; i < a.length; i++) if (b[i] > a[i]) result[i] = b[i]
  return result
}

// Even-odd fill with pixel centers as samples. No antialiasing or alpha
// threshold from the display canvas enters the model boundary.
function lasso(points, w, h, span) {
  if (points.length < 3) return
  for (let y = 0; y < h; y++) {
    const scan = y + .5, xs = []
    let a = points[points.length - 1]
    for (const b of points) {
      if ((a.y > scan) !== (b.y > scan)) {
        xs.push(a.x + (b.x - a.x) * (scan - a.y) / (b.y - a.y))
      }
      a = b
    }
    xs.sort((a,b) => a - b)
    for (let k = 1; k < xs.length; k += 2)
      span(y, Math.max(0, Math.ceil(xs[k-1] - .5)), Math.min(w, Math.ceil(xs[k] - .5)))
  }
}

// Sweep a round tip between samples. Snap one-pixel dots to the intended cell.
function brush(points, w, h, size, span) {
  const radius = size / 2
  let a = points[0]
  for (const b of points) {
    const length = Math.hypot(b.x-a.x, b.y-a.y)
    const steps = Math.max(1, Math.ceil(length / Math.max(.4, radius / 6)))
    for (let i = 1; i <= steps; i++) {
      const x = a.x + (b.x-a.x)*i/steps, y = a.y + (b.y-a.y)*i/steps
      if (size === 1) {
        if (x>=0 && x<w && y>=0 && y<h) span(Math.floor(y), Math.floor(x), Math.floor(x)+1)
        continue
      }
      const end = Math.min(h, Math.ceil(y+radius))
      for (let j = Math.max(0, Math.floor(y-radius)); j < end; j++) {
        const dx = Math.sqrt(radius*radius - (j+.5-y)**2)
        if (dx > 0) span(j, Math.max(0,Math.ceil(x-dx-.5)), Math.min(w,Math.ceil(x+dx-.5)))
      }
    }
    a = b
  }
}

function session(w,h,{region=null,accepted=null,pending:restored=null}={}) {
  const n = w*h
  if (region) check(region)
  if (accepted) check(accepted)
  const base = timeline({region,accepted:accepted ?? new Uint8Array(n)}, n)
  let pending = null
  function check(mask) {
    if (!(mask instanceof Uint8Array || mask instanceof Uint8ClampedArray) || mask.length !== n)
      throw Error('The mask must match the original image dimensions.')
  }
  function rebuild() {
    const {edits} = pending.history.value
    if (!marked(edits)) {
      pending.value = pending.base
      return
    }
    const value = pending.base.slice()
    const {region} = base.value
    for (let i = 0; i < n; i++) {
      if (region && !region[i]) continue
      if (edits[i] === 1) value[i] = 255
      else if (edits[i] === 2) value[i] = 0
    }
    pending.value = value
  }
  function openPreview(raw,label,{adjusted=raw,corrections=null,workingKept=null}={}) {
    check(raw)
    check(adjusted)
    if (corrections) check(corrections)
    if (workingKept) check(workingKept)
    const {region,accepted} = base.value
    if (region && !marked(region)) throw Error('Draw a region first.')
    const prediction = clipped(raw,region)
    const matte = adjusted === raw ? prediction : clipped(adjusted,region)
    pending = {raw:prediction,base:matte,label,value:matte,
      history:timeline({edits:corrections ?? new Uint8Array(n),kept:workingKept ?? accepted},n)}
    rebuild()
  }
  if (restored) openPreview(restored.raw,restored.label ?? 'Preview',restored)
  return {
    get history() { return pending?.history ?? base },
    get current() { return base.value },
    get workingKept() { return pending?.history.value.kept ?? base.value.accepted },
    get keptEdited() { return this.workingKept !== base.value.accepted },
    get canAccept() {
      return !!pending && (marked(pending.value) || this.keptEdited)
    },
    get pending() { return pending },
    select(region) {
      if (pending) throw Error('Accept or reject the active preview first.')
      if (region !== null) {
        check(region)
        if (region.some(v => v !== 0 && v !== 255)) throw Error('Choose a binary region.')
      }
      base.push({region,accepted:base.value.accepted})
    },
    preview(mask,label,adjusted) {
      if (pending) throw Error('Accept or reject the active preview first.')
      openPreview(mask,label,{adjusted})
    },
    adjust(mask) {
      check(mask)
      if (!pending) throw Error('Run a preview first.')
      if (pending.base === mask) return false
      pending.base = clipped(mask,base.value.region)
      rebuild()
      return true
    },
    reject() { pending = null },
    commit() {
      const candidate = pending?.value ?? base.value.region
      if (pending ? !this.canAccept : !marked(candidate)) return false
      base.push({region:null,accepted:combine(this.workingKept,candidate)})
      pending = null
      return true
    },
    move(dir) {
      if (!this.history.move(dir)) return false
      if (pending) rebuild()
      return true
    },
    draw({points,tool,size,remove,target}) {
      const {region,accepted} = base.value
      // Copy only the planes this stroke touches. Until Accept, both the
      // preview overrides and any kept retouches belong to the same history.
      const before = pending?.history.value
      const originalKept = this.workingKept
      let kept = originalKept, edits = before?.edits, area = region
      const value = remove ? 0 : 255, override = remove ? 2 : 1
      function span(y,x0,x1) {
        for (let j=y*w+x0,end=y*w+x1; j<end; j++) {
          const inside = !region || !!region[j]
          if (pending && inside && target!=='kept' && edits[j]!==override) {
            if (edits===before.edits) edits=edits.slice()
            edits[j]=override
          }
          // Combined removal must clear overlaps. Outside the input the
          // prediction stays clipped, so only manual kept pixels can change.
          if (target==='kept' || (target==='combined' && (remove || !inside))) {
            if (kept[j]===value) continue
            if (kept===originalKept) kept=kept.slice()
            kept[j]=value
          } else if (!pending && (area?.[j] ?? 0)!==value) {
            if (area===region) area=region?.slice() ?? new Uint8Array(n)
            area[j]=value
          }
        }
      }
      if (tool === 'lasso') lasso(points,w,h,span)
      else brush(points,w,h,size,span)
      if (pending) {
        if (kept===originalKept && edits===before.edits) return false
        pending.history.push({edits,kept})
        if (edits!==before.edits) rebuild()
      } else if (kept!==accepted) base.push({region,accepted:kept,direct:true})
      else if (area!==region) base.push({region:area,accepted})
      else return false
      return true
    }
  }
}

function controls(root) {
  const icon = d => '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+d+'"/></svg>'
  const button = (id,text,title,path) =>
    '<button type="button" data-ed="'+id+'" title="'+title+'" aria-label="'+(text||title)+'">'+
      (path ? icon(path) : '')+text+'</button>'
  const views = [
    ['overlay','Overlay','Selection overlay on the original artwork'],
    ['original','Source art','Original artwork'],
    ['current','Kept','Kept only · accepted pixels'],
    ['raw','As run','Unchanged result · available during preview'],
    ['draft','Preview','Preview only · current result with edits'],
    ['fg','Foreground','Foreground · kept pixels and current preview'],
    ['bg','Background','Hole background · transparent where pixels are selected'],
    ['mask','Mask','Grayscale mask · white keeps pixels'],
    ['frame','Overframe','Overframe proof · illustrative frame']
  ]
  const viewButton = ([id,label,title]) =>
    '<button type="button" data-view="'+id+'" title="'+title+'">'+label+'</button>'
  root.innerHTML = `
    <div class="ed-row ed-tools">
      <div class="ed-group">
        ${button('brush','Brush','Paint a stroke (B)','M9 13 18 3q3-2 3 1l-9 11M9 13q-4-1-5 4l-2 3q9 2 10-5Z')}
        ${button('lasso','Lasso','Drag a closed area (L)','M6 15C-6 6 11 1 17 5S24 15 10 16M8 15q-5-2-4 2t5-1l3 5')}
        ${button('pan','','Pan (hold Space)','M5 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v8l2-2q3-2 3 1l-6 9H8l-5-7Q1 10 5 12Z')}
      </div>
      <div class="ed-group">
        ${button('add','Add','Include pixels (+)','M4 12h16M12 4v16')}
        ${button('remove','Remove','Exclude pixels (Alt reverses a stroke)','M4 12h16')}
      </div>
      <label class="ed-size"><input type="range" data-ed="size" min="1" max="120" value="24" aria-label="Brush diameter in source pixels"><output data-ed="diam"></output></label>
      <div class="ed-group ed-right">
        ${button('undo','','Undo','M9 4 3 10l6 6M4 10h10a5 5 0 1 1 0 10h-3')}
        ${button('redo','','Redo','M15 4l6 6-6 6M20 10H10a5 5 0 0 0 0 10h3')}
      </div>
      <div class="ed-group" data-ed="views" role="toolbar" aria-label="Canvas view">
        <div>${views.slice(0,5).map(viewButton).join('')}</div>
        <div>${views.slice(5).map(viewButton).join('')}</div>
      </div>
    </div>
    <div class="ed-stage" data-ed="stage">
      <div class="ed-holder" data-ed="holder">
        <canvas id="artboard" data-ed="art" aria-label="Draw on the original artwork" tabindex="0"></canvas>
        <canvas data-ed="trace" aria-hidden="true"></canvas>
      </div>
      <canvas data-ed="selection" aria-hidden="true" hidden></canvas>
      <canvas data-ed="outline" aria-hidden="true" hidden></canvas>
      <span data-ed="tip"></span>
    </div>
    <div class="ed-row ed-views">
      <label class="ed-overlay"><input data-ed="overlay" type="checkbox" checked>Selection overlay</label>
      <label class="ed-overlay"><input data-ed="animate" type="checkbox" checked>Animate selection outline</label>
      <div data-ed="legend"></div>
      <div data-ed="proof" class="ed-group">
        ${['Checker','White','Black','Violet'].map(name=>button(name,'',name+' background')).join('')}
      </div>
      <div class="ed-group ed-right">
        ${button('out','','Zoom out','M4 12h16')}
        <output data-ed="zoom" title="Magnification relative to Fit"></output>
        ${button('in','','Zoom in','M4 12h16M12 4v16')}
        ${button('fit','Fit','Fit to canvas (0)')}
      </div>
    </div>
    <div class="ed-row ed-state">
      <div data-ed="targets" class="ed-group">
        ${button('whole','Whole','Use the whole original and clear any region')}
        ${button('region','Region','Draw a region on the original')}
        ${button('kept','Edit kept','Retouch the kept mask directly')}
      </div>
      <strong data-ed="pending">Edit preview</strong>
      <div class="ed-right ed-actions">
        ${button('clear','Clear region','Clear the region and stay in region mode')}
        ${button('keep','Keep as drawn','Add this exact area without running a model')}
        ${button('reject','Reject','Discard preview, preserve input and kept pixels')}
        ${button('accept','Accept','Add preview to kept pixels')}
      </div>
      <div data-ed="hint" role="status"></div>
    </div>`
  return Object.fromEntries(Array.from(root.querySelectorAll('[data-ed]'), e => [e.dataset.ed,e]))
}

// Display-only guides. Build contours once per immutable source plane. Walking
// with the selected cell on the right separates diagonal islands, winds holes
// backwards and lets the dashed stroke turn corners without reversing phase.
function hatchPlane(bytes,w,h) {
  if (!marked(bytes)) return null
  const alpha=document.createElement('canvas')
  alpha.width=w; alpha.height=h
  const ctx=alpha.getContext('2d'), image=ctx.createImageData(w,h)
  const path=new Path2D(), seen=new Uint8Array(w*h), segments=[]
  const dx=[1,0,-1,0], dy=[0,1,0,-1]
  const rightX=[0,-1,-1,0], rightY=[0,0,-1,-1]
  function inside(x,y,dir) {
    x+=rightX[dir]; y+=rightY[dir]
    return x>=0 && y>=0 && x<w && y<h && bytes[y*w+x]>=64
  }
  for (let i=0;i<bytes.length;i++) {
    image.data[i*4+3]=bytes[i]
    // Each closed loop has an eastbound edge across the top of a cell.
    if (bytes[i]<64 || seen[i] || (i>=w && bytes[i-w]>=64)) continue
    const startX=i%w, startY=Math.floor(i/w)
    let x=startX,y=startY,dir=0,fromX=x,fromY=y
    path.moveTo(x,y)
    do {
      if (!dir) seen[y*w+x]=1
      x+=dx[dir]; y+=dy[dir]
      const left=(dir+3)%4
      const next=!inside(x,y,dir) ? (dir+1)%4 : inside(x,y,left) ? left : dir
      if (next!==dir || (x===startX && y===startY && !next)) {
        path.lineTo(x,y)
        segments.push(fromX,fromY,x,y)
        fromX=x; fromY=y
      }
      dir=next
    } while (x!==startX || y!==startY || dir)
    path.closePath()
  }
  ctx.putImageData(image,0,0)
  return {bytes,alpha,path,segments:new Int32Array(segments)}
}

function hatchTile(light,dark) {
  const tile=document.createElement('canvas')
  tile.width=tile.height=32
  const ctx=tile.getContext('2d')
  // A 2x tile, repeated every 16 CSS pixels along either screen axis.
  const bands=ctx.createLinearGradient(0,0,32,32)
  for (let i=0;i<4;i++) {
    bands.addColorStop(i/4,i%2?dark:light)
    bands.addColorStop((i+1)/4,i%2?dark:light)
  }
  ctx.fillStyle=bands
  ctx.fillRect(0,0,32,32)
  return tile
}

// Both users supply the artwork origin and scale in CSS pixels. Even at very
// high magnification, only the visible viewport gets a high-DPI drawing buffer.
// Compare uses a single static canvas. The editor supplies a separate outline.
export function createHatch(fill,outline=fill) {
  const tones=[
    {tile:hatchTile('#36ffd885','#003c446e'),ink:'#032f33',shine:'#c2fff1'},
    {tile:hatchTile('#ffca3696','#6d300074'),ink:'#402000',shine:'#fff5bc'}
  ]
  const paint=fill.getContext('2d'), edge=outline.getContext('2d')
  const scratch=document.createElement('canvas')
  let planes=[], contours=[], phase=0
  function buffer(canvas,width,height) {
    if (canvas.width!==width) canvas.width=width
    if (canvas.height!==height) canvas.height=height
  }
  function clear() {
    fill.hidden=outline.hidden=true
    contours=[]
  }

  function reset() {
    clear()
    planes=[]
    phase=0
    for (const canvas of new Set([fill,outline,scratch])) buffer(canvas,0,0)
  }
  function stroke() {
    if (outline!==fill) edge.clearRect(0,0,outline.width,outline.height)
    for (const {plane,tone,s,x,y,ratio} of contours) {
      edge.save()
      edge.setTransform(s,0,0,s,x,y)
      // Clip the full stroke inwards at the same 64/255 guide threshold
      // as the original editor. Low-alpha feathering still gets striped.
      edge.clip(plane.path)
      edge.lineJoin='round'
      edge.strokeStyle=tone.ink
      edge.lineWidth=3.6*ratio/s
      edge.stroke(plane.path)
      edge.strokeStyle=tone.shine
      edge.lineWidth=2.8*ratio/s
      edge.setLineDash([5*ratio/s,5*ratio/s])
      edge.lineDashOffset=-phase*ratio/s
      edge.stroke(plane.path)
      edge.restore()
    }
  }
  function draw({width,height,x,y,scale,w,h,kept,preview,strength=1,previewStrength=strength}) {
    if (!width || !height || !w || !h || !scale) return clear()
    const ratio=Math.min(2,window.devicePixelRatio||1)
    const pw=Math.ceil(width*ratio), ph=Math.ceil(height*ratio)
    const s=scale*ratio, ox=x*ratio, oy=y*ratio
    planes=[kept,preview].map((bytes,i)=>{
      const prev=planes[i]
      return prev && prev.bytes===bytes && prev.alpha.width===w && prev.alpha.height===h
        ? prev : hatchPlane(bytes,w,h)
    })
    if (!planes.some(Boolean)) return clear()
    buffer(fill,pw,ph)
    paint.clearRect(0,0,pw,ph)
    contours=[]
    for (const [i,plane] of planes.entries()) {
      if (!plane) continue
      const tone=tones[i]
      const dst=i && planes[0]?scratch:fill
      buffer(dst,pw,ph)
      const ctx=dst.getContext('2d')
      ctx.save()
      ctx.imageSmoothingEnabled=false
      if (dst===scratch) ctx.clearRect(0,0,pw,ph)
      ctx.drawImage(plane.alpha,ox,oy,w*s,h*s)
      ctx.globalCompositeOperation='source-in'
      ctx.globalAlpha=i?previewStrength:strength
      ctx.setTransform(ratio/2,0,0,ratio/2,ox,oy)
      ctx.fillStyle=ctx.createPattern(tone.tile,'repeat')
      ctx.fillRect(-2*x-2,-2*y-2,2*width+4,2*height+4)
      ctx.restore()
      if (dst===scratch) paint.drawImage(dst,0,0)
      // Fully panned-away contours (even a zoom into the solid interior)
      // need neither strokes nor an animation clock.
      const a=plane.segments
      for (let j=0;j<a.length;j+=4) {
        if (Math.max(a[j],a[j+2])*s+ox<0 || Math.min(a[j],a[j+2])*s+ox>=pw ||
            Math.max(a[j+1],a[j+3])*s+oy<0 || Math.min(a[j+1],a[j+3])*s+oy>=ph) continue
        contours.push({plane,tone,s,x:ox,y:oy,ratio})
        break
      }
    }
    fill.hidden=false
    if (outline!==fill) {
      outline.hidden=!contours.length
      if (contours.length) buffer(outline,pw,ph)
    }
    if (contours.length) stroke()
  }
  return {draw,clear,reset,get visible(){return !!contours.length},
    advance() {phase=(phase+.5)%10;stroke()}}
}

export function createEditor(root,{onChange = () => {}} = {}) {
  const ui = controls(root)
  const viewButtons = Array.from(ui.views.querySelectorAll('button[data-view]'))
  let activeView = 'overlay'
  const ctx = ui.art.getContext('2d')
  const pen = ui.trace.getContext('2d')
  const hatch=createHatch(ui.selection,ui.outline)
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)')
  let clock=null, visible=false, motion=true, covered=false, edgePending=false
  const retouchModes = new Map()
  const retouch = () => ['current','fg','bg'].includes(activeView)
  const removing = () => retouch() ? (retouchModes.get(activeView) ?? activeView!=='bg') : remove
  const layer = document.createElement('canvas')
  const matte = layer.getContext('2d')
  let w=0,h=0,image=null,model=null
  let tool='brush',remove=false,editKept=false,space=false,gesture=null,proof='Checker'
  let zoom=1,scale=1,panX=0,panY=0,viewBefore,editBefore
  const clamp = (n,min,max) => Math.max(min, Math.min(n,max))
  const target = () => model?.pending ? 'pending' : editKept ? 'kept' : model?.current.region ? 'region' : 'whole'
  function strokeTarget() {
    if (!retouch()) return target()
    return !model.pending || activeView==='current' ? 'kept' : 'combined'
  }
  const state = () => {
    const {accepted,region} = model?.current ?? {accepted:EMPTY,region:null}
    const p = model?.pending
    return {width:w,height:h,editingKept:editKept,region,accepted,regionEmpty:!!region&&!marked(region),hasAccepted:marked(accepted),
      workingKept:model?.workingKept ?? accepted,keptEdited:!!model?.keptEdited,
      draft:p?.value ?? null,label:p?.label ?? '',manual:marked(p?.history.value.edits)||!!model?.keptEdited,
      pending:p ? {raw:p.raw,corrections:marked(p.history.value.edits) ? p.history.value.edits : null,
        workingKept:model.keptEdited ? model.workingKept : null,label:p.label} : null,
      view:activeView,motion,overlay:ui.overlay.checked}
  }

  function place() {
    if (!w) return
    const sw = ui.stage.clientWidth, sh = ui.stage.clientHeight
    scale = Math.max(.0001,Math.min((sw-16)/w,(sh-16)/h)*zoom)
    const maxX = Math.max(0,(w*scale-sw)/2+8), maxY = Math.max(0,(h*scale-sh)/2+8)
    panX = clamp(panX,-maxX,maxX)
    panY = clamp(panY,-maxY,maxY)
    Object.assign(ui.holder.style,{width:w*scale+'px',height:h*scale+'px',
      left:((sw-w*scale)/2+panX)+'px',top:((sh-h*scale)/2+panY)+'px'})
    ui.art.style.imageRendering = scale >= 3 ? 'pixelated' : 'auto'
    ui.zoom.value = Math.round(zoom*100)+'%'
    ui.out.disabled = zoom<=1
    ui.in.disabled = zoom>=24
    ui.tip.hidden = true
    renderSelection()
  }
  function magnify(factor,x=0,y=0) {
    if (gesture) return
    const next = clamp(zoom*factor,1,24)
    panX = x - (x-panX)*next/zoom
    panY = y - (y-panY)*next/zoom
    zoom = next
    place()
  }
  function syncMotion() {
    const still=activeView==='mask'
    ui.animate.disabled=reduced.matches || !ui.overlay.checked || still
    ui.animate.checked=motion && !reduced.matches
    ui.animate.parentElement.title=reduced.matches ? 'Motion paused by your system setting' :
      still ? 'Mask outlines stay still' : !ui.overlay.checked ? 'Enable Selection overlay first' :
      'Pause while drawing and keep the stripes still'
    const run=model && ui.animate.checked && !ui.animate.disabled && hatch.visible && visible &&
      !document.hidden && !gesture && !covered
    if (run && clock===null) clock=setInterval(()=>hatch.advance(),85)
    if (!run && clock!==null) {clearInterval(clock);clock=null}
  }
  function renderSelection() {
    if (!model || !ui.overlay.checked) hatch.clear()
    else {
      const view=activeView, p=model.pending, region=model.current.region
      const kept=['raw','draft'].includes(view)?null:model.workingKept
      const preview=p ? (view==='current'?null:view==='raw'?p.raw:p.value) : editKept?null:region
      const strength=view==='overlay' ? 1 : view==='bg' ? .19 : .48
      hatch.draw({width:ui.stage.clientWidth,height:ui.stage.clientHeight,
        x:parseFloat(ui.holder.style.left),y:parseFloat(ui.holder.style.top),
        scale,w,h,kept,preview,strength,previewStrength:!p && retouch() ? .14 : strength})
    }
    syncMotion()
  }
  function render() {
    if (!model) return
    renderSelection()
    const accepted=model.workingKept, p=model.pending
    const view = activeView
    ctx.clearRect(0,0,w,h)
    if (view==='original'||view==='overlay') { ctx.drawImage(image,0,0); return }
    const pixels = matte.createImageData(w,h), data = pixels.data
    const mask = view==='current' ? accepted : view==='raw' ? p.raw : view==='draft' ? p.value : combine(accepted,p?.value)
    if (view==='mask') {
      for (let i=0;i<mask.length;i++) {
        const j=i*4
        data[j]=data[j+1]=data[j+2]=mask[i]; data[j+3]=255
      }
      ctx.putImageData(pixels,0,0)
      return
    }
    for (let i=0;i<mask.length;i++) data[i*4+3] = view==='bg' ? 255-mask[i] : mask[i]
    matte.putImageData(pixels,0,0)
    matte.globalCompositeOperation='source-in'
    matte.drawImage(image,0,0)
    matte.globalCompositeOperation='source-over'
    if (view==='frame') {
      const m=Math.min(w,h), x=w*.11, y=h*.11
      ctx.fillStyle='#342a29'; ctx.fillRect(0,0,w,h)
      ctx.strokeStyle='#a17b4c'; ctx.lineWidth=m*.025; ctx.strokeRect(x,y,w-2*x,h-2*y)
      ctx.strokeStyle='#f5dfae'; ctx.lineWidth=m*.006; ctx.strokeRect(x,y,w-2*x,h-2*y)
      ctx.save()
      ctx.beginPath(); ctx.rect(x,y,w-2*x,h-2*y); ctx.clip()
      ctx.drawImage(image,0,0)
      ctx.restore()
      // Paint the cutout only beyond the art window. Repainting a translucent
      // source over itself inside the opening would change its opacity.
      ctx.save()
      ctx.beginPath(); ctx.rect(0,0,w,h); ctx.rect(x,y,w-2*x,h-2*y); ctx.clip('evenodd')
      ctx.drawImage(layer,0,0)
      ctx.restore()
    } else ctx.drawImage(layer,0,0)
  }


  function setView(name) {
    if (name===activeView) return
    activeView = name
    display()
    render()
    onChange(state())
  }
  function display() {
    const t=target(), v=activeView, p=model?.pending, r=model?.current.region
    const editing = retouch() || v==='overlay' || (p && v==='draft') || ((p || editKept) && v==='mask')
    ui.targets.hidden=!!p
    ui.pending.hidden=ui.accept.hidden=ui.reject.hidden=!p
    ui.clear.hidden=!!p||!r||editKept
    ui.keep.hidden=!!p||editKept
    ui.holder.hidden=!image
    ui.tip.hidden = true
    ui.art.style.cursor = space||tool==='pan'||!editing ? 'grab' : 'crosshair'
    ui.stage.dataset.edit = editing ? 'yes' : 'no'
    ui.proof.hidden=!['current','fg','bg','draft','raw'].includes(v)
    ui.holder.dataset.proof=ui.proof.hidden ? 'Checker' : proof
    ui.legend.hidden=!ui.proof.hidden
    ui.legend.textContent = v==='overlay' ? '' : v==='frame' ? 'Illustrative crop' : v==='mask' ? 'White keeps pixels' : 'Source art'
    if (v==='overlay') {
      const key = (text,kind) => {
        const tag=document.createElement('span')
        tag.className='ed-'+kind; tag.textContent=text
        ui.legend.append(tag)
      }
      if (ui.overlay.checked && marked(model?.workingKept)) key('Kept','mint')
      if (ui.overlay.checked && (p || (r && !editKept))) key(p?'Preview':'Region','gold')
      if (!ui.legend.childElementCount) ui.legend.textContent='Original'
    }
    for (const button of viewButtons) {
      const name = button.dataset.view
      button.disabled = !p && (name==='raw' || name==='draft')
      button.setAttribute('aria-pressed',String(name===v))
      button.tabIndex = name===v ? 0 : -1
    }
    for (const id of ['whole','region','kept','brush','lasso','pan','add','remove','Checker','Black','White','Violet'])
      ui[id].setAttribute('aria-pressed',String([t,tool,removing()?'remove':'add',proof].includes(id)))
    for (const id of ['whole','region','kept','reject','clear','add','remove','size','brush','lasso'])
      ui[id].disabled = !model
    ui.undo.disabled = !model?.history.canUndo
    ui.redo.disabled = !model?.history.canRedo
    ui.accept.disabled = edgePending || !model?.canAccept
    ui.keep.disabled = !marked(r)
    ui.size.disabled ||= tool!=='brush'
    ui.diam.value=ui.size.value+' px'
    ui.pending.textContent=model?.keptEdited?'Preview + kept edits':'Edit preview'
    const operation=removing()?'Remove from':'Add to'
    const hint = !model ? 'Open artwork to start.' :
      p && !model.canAccept ? 'Empty preview. Use Add, Undo or Reject.' :
      retouch() ? (!p ? operation+' the kept mask directly. The input area stays unchanged.' :
        v==='current' ? operation+' kept pixels only. Accept saves both layers. Reject discards both edits.' :
        operation+' the combined selection.'+(r?' Outside the region, only kept pixels change.':' Reject discards both edits.')) :
      !editing ? (v==='frame' ? 'Illustration only. Foreground extends across a sample inset frame.' :
      'View only. Choose Brush or Lasso to return to editing.') :
      p ? (model.keptEdited?'Accept saves both edits. Reject discards both.':'Accept adds the preview to kept pixels.')+
        (r?' Preview edits stay inside the region.':' Remove affects only this preview.') :
      editKept ? 'Direct edits change the kept mask. Choose Region to isolate another piece.' :
      r ? (marked(r) ? 'Run on the selected area or keep it exactly as drawn.' :
        'Empty region. Draw on the original or choose Whole to run on all pixels.') :
      'Run on the whole original, or draw a region with Brush and Lasso.'
    ui.hint.textContent=hint
  }
  function refresh() {
    display(); render(); onChange(state())
  }
  function cancelGesture() {
    if (!gesture) return false
    const {id} = gesture
    gesture=null
    if (ui.art.hasPointerCapture(id)) ui.art.releasePointerCapture(id)
    syncMotion()
    pen.clearRect(0,0,w,h)
    ui.tip.hidden=true
    return true
  }
  function choose(id) {
    if (gesture) return
    if (['Checker','Black','White','Violet'].includes(id)) {proof=id;display();return}
    if (id==='fit') return magnify(1/zoom)
    if (id==='in'||id==='out') return magnify(id==='in'?1.4:1/1.4)
    if (id==='pan') {tool=id;display();return}
    if (!model||ui[id].disabled) return
    if (['brush','lasso','add','remove'].includes(id)) {
      if (id==='brush'||id==='lasso') tool=id
      else {
        if (retouch()) retouchModes.set(activeView,id==='remove')
        else remove=id==='remove'
        if (tool==='pan') tool='brush'
      }
      if (ui.stage.dataset.edit==='no') setView('overlay')
      else display()
      return
    }
    if (id==='reject') return api.reject()
    if (id==='undo'||id==='redo') {
      const before=model.current
      if (!model.move(id==='undo'?-1:1)) return
      if (!model.pending) editKept = !!(id==='undo' ? before : model.current).direct
    } else if (id==='accept'||id==='keep') {
      if (!model.commit()) return
      editKept=false; remove=false; tool='brush'
    } else if (id==='kept'||id==='region'||id==='whole'||id==='clear') {
      if (model.pending) return
      editKept=id==='kept'
      if (id==='whole' && model.current.region) model.select(null)
      if (id==='clear'||(id==='region'&&!model.current.region)) model.select(new Uint8Array(w*h))
      if (tool==='pan') tool='brush'
      remove=false
    } else return
    if (!retouch() || ['whole','region','clear'].includes(id)) activeView='overlay'
    refresh()
  }

  function nativePoint(e,b=ui.art.getBoundingClientRect()) {
    return {x:(e.clientX-b.left)*w/b.width, y:(e.clientY-b.top)*h/b.height}
  }
  function cursor(e) {
    ui.tip.hidden=tool!=='brush'||space||ui.stage.dataset.edit==='no'||gesture?.tool==='pan'
    if (ui.tip.hidden) return
    const b=ui.stage.getBoundingClientRect(),d=Number(ui.size.value)*scale
    ui.tip.style.cssText='width:'+d+'px;height:'+d+'px;left:'+(e.clientX-b.left)+'px;top:'+(e.clientY-b.top)+'px;border-color:'+((removing()!==e.altKey)?'var(--red)':'white')
  }
  function trace(start=0) {
    const g=gesture,points=g.points, b=points[points.length-1]
    pen.strokeStyle=pen.fillStyle=g.remove?'#ff664f':'#ffd15e'
    pen.lineJoin=pen.lineCap='round'
    pen.beginPath()
    if (g.tool==='brush') {
      pen.lineWidth=g.size
      if (!start) {pen.arc(b.x,b.y,g.size/2,0,Math.PI*2);pen.fill()}
      else {
        const a=points[start-1]
        pen.moveTo(a.x,a.y)
        for (let i=start;i<points.length;i++) pen.lineTo(points[i].x,points[i].y)
        pen.stroke()
      }
    } else {
      pen.clearRect(0,0,w,h)
      pen.lineWidth=Math.max(1,2/scale)
      for (const point of points) pen.lineTo(point.x,point.y)
      pen.closePath()
      pen.globalAlpha=.35; pen.fill('evenodd'); pen.globalAlpha=1; pen.stroke()
    }
  }
  ui.art.addEventListener('pointerdown',e=>{
    if (gesture||!model||![0,1].includes(e.button)) return
    const pan=space||tool==='pan'||e.button===1||ui.stage.dataset.edit==='no'
    e.preventDefault()
    ui.art.focus({preventScroll:true})
    ui.art.setPointerCapture(e.pointerId)
    gesture={id:e.pointerId,points:[nativePoint(e)],size:+ui.size.value,tool:pan?'pan':tool,target:strokeTarget(),
      remove:removing()!==e.altKey,x:e.clientX-panX,y:e.clientY-panY}
    syncMotion()
    if (!pan) trace()
    cursor(e)
  })
  function drag(e) {
    cursor(e)
    if (gesture?.id!==e.pointerId) return
    if (gesture.tool==='pan') {
      panX=e.clientX-gesture.x; panY=e.clientY-gesture.y; place()
    } else {
      const first=gesture.points.length
      const bounds=ui.art.getBoundingClientRect()
      const samples=e.getCoalescedEvents?.()
      for (const sample of samples?.length ? samples : [e]) gesture.points.push(nativePoint(sample,bounds))
      trace(first)
    }
  }
  ui.art.addEventListener('pointermove',drag)
  ui.art.addEventListener('pointerup',e=>{
    if (gesture?.id!==e.pointerId) return
    drag(e)
    const g=gesture
    cancelGesture()
    if (g.tool!=='pan'&&model.draw(g)) {
      if (!model.pending && g.target==='kept') editKept=true
      refresh()
    }
  })
  for (const event of ['pointercancel','lostpointercapture'])
    ui.art.addEventListener(event,e=>{if (gesture?.id===e.pointerId) cancelGesture()})
  ui.art.addEventListener('pointerleave',()=>{ui.tip.hidden=true})
  ui.stage.addEventListener('wheel',e=>{
    if (!model||!e.deltaY) return
    e.preventDefault()
    const b=ui.stage.getBoundingClientRect()
    magnify(Math.exp(-clamp(e.deltaY*(e.deltaMode?14:1),-150,150)*.0025), e.clientX-b.left-b.width/2,e.clientY-b.top-b.height/2)
  },{passive:false})
  // The whole view toolbar takes one Tab stop. Arrow keys select the
  // next available view without changing the mask or its undo history.
  for (const button of viewButtons) {
    button.addEventListener('click',()=>{
      cancelGesture()
      setView(button.dataset.view)
    })
  }
  ui.views.addEventListener('keydown',e=>{
    if (e.altKey || e.metaKey || e.ctrlKey) return
    const enabled = viewButtons.filter(button=>!button.disabled)
    const i = enabled.indexOf(e.target), n = enabled.length
    if (i<0) return
    let next
    switch (e.key) {
      case 'ArrowLeft': case 'ArrowUp': next = (i+n-1)%n; break
      case 'ArrowRight': case 'ArrowDown': next = (i+1)%n; break
      case 'Home': next = 0; break
      case 'End': next = n-1; break
      default: return
    }
    e.preventDefault()
    enabled[next].focus({preventScroll:true})
    enabled[next].click()
  })
  ui.animate.addEventListener('change',()=>{motion=ui.animate.checked;syncMotion();onChange(state())})
  reduced.addEventListener('change',syncMotion)
  document.addEventListener('visibilitychange',syncMotion)
  new IntersectionObserver(([entry])=>{
    visible=entry.isIntersecting && entry.intersectionRatio>0
    syncMotion()
  }).observe(ui.stage)
  ui.overlay.addEventListener('change',()=>{display();renderSelection();onChange(state())})
  ui.size.addEventListener('input',()=>{ui.diam.value=ui.size.value+' px'})
  root.querySelectorAll('button[data-ed]').forEach(b=>b.addEventListener('click',()=>choose(b.dataset.ed)))
  root.addEventListener('keydown',e=>{
    if (!model || covered || e.target.matches('input,select,textarea')||e.altKey) return
    const key=e.key.toLowerCase()
    if (key===' '&&e.target===ui.art) {e.preventDefault();space=true;display();return}
    if (key==='escape') {if (cancelGesture()) e.preventDefault();return}
    const id=e.metaKey||e.ctrlKey ? (key==='z'?(e.shiftKey?'redo':'undo'):key==='y'?'redo':null) :
      ({b:'brush',l:'lasso','0':'fit','+':'add','-':'remove'})[key]
    if (id) {e.preventDefault();choose(id)}
    if ((key==='['||key===']')&&!ui.size.disabled) {
      ui.size.value=+ui.size.value+(key==='['?-1:1);display()
    }
  })
  window.addEventListener('keyup',e=>{if (space&&e.key===' ') {space=false;display()}})
  window.addEventListener('blur',()=>{if (model) {space=false;cancelGesture();display()}})
  new ResizeObserver(place).observe(ui.stage)

  const api = {
    state,
    // Input and state planes are read-only. Only a gesture's changed planes
    // are copied, so timeline and project snapshots can share them safely.
    load(source,{region=null,accepted=null,pending=null,view='overlay',motion:animate=true,overlay=true}={}) {
      const width=source.naturalWidth||source.width, height=source.naturalHeight||source.height
      if (!(width&&height)) throw Error('Decode the source image before editing.')
      const next=session(width,height,{region,accepted,pending})
      cancelGesture()
      hatch.reset()
      model=next
      image=source; w=width; h=height
      retouchModes.clear()
      for (const canvas of [ui.art,ui.trace,layer]) {canvas.width=w;canvas.height=h}
      zoom=1;panX=panY=0;editKept=remove=space=edgePending=false;tool='brush'
      activeView=viewButtons.some(button=>button.dataset.view===view) &&
        (pending || !['raw','draft'].includes(view)) ? view : 'overlay'
      motion=animate
      ui.overlay.checked=overlay
      viewBefore='overlay'
      editBefore={editKept:false,tool:'brush',remove:false}
      place();refresh()
    },
    clear() {
      cancelGesture()
      model=image=null;w=h=0;space=edgePending=false
      hatch.reset()
      for (const canvas of [ui.art,ui.trace,layer]) {canvas.width=0;canvas.height=0}
      display();syncMotion()
    },
    cancelGesture,
    setCovered(value) {
      covered=!!value
      if (covered) {space=false;cancelGesture()}
      syncMotion()
    },
    setEdgePending(value) {
      if (edgePending===!!value) return
      edgePending=!!value
      ui.accept.disabled=edgePending || !model?.canAccept
    },
    select(mask) {
      if (!model) throw Error('Wait for the artwork to be ready.')
      cancelGesture();model.select(mask);editKept=remove=false;tool='brush'
      activeView='overlay';refresh()
    },
    preview(raw,label='Preview',adjusted=raw) {
      cancelGesture(); model.preview(raw,label,adjusted)
      viewBefore=activeView;editBefore={editKept,tool,remove}
      activeView='overlay';tool='brush';remove=false;editKept=false
      refresh()
    },
    adjust(mask) {
      if (!model?.pending || !model.adjust(mask)) return
      // A worker result updates the derived preview. It leaves the selected
      // view and editable snapshot intact, including on reopen in As run.
      display();render()
    },
    reject() {
      if (!model?.pending) return
      cancelGesture();model.reject()
      activeView=viewBefore
      ;({editKept,tool,remove}=editBefore)
      refresh()
    }
  }
  display()
  return api
}
