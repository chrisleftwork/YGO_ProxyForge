import { createHatch } from './editor.js'

// All result panes look through a common camera in original image pixels.
// The canvases are native-size proofs. Navigation changes CSS transforms only.
export function createComparisonViewer(dialog,{onChoose=()=>{}}={}) {
  const board=dialog.querySelector('#cutout-results')
  const refs=dialog.querySelector('#cvReferences')
  const control=name=>dialog.querySelector('[data-cv="'+name+'"]')
  const modes=Array.from(dialog.querySelectorAll('[data-cv-mode]'))
  const swatches=Array.from(dialog.querySelectorAll('[data-cv-bg]'))
  const data=new WeakMap(), touches=new Map(), results=new Map(), repaint=new Set()
  const clamp=(v,min,max)=>Math.max(min,Math.min(max,v))
  let panes=[], source=null, width=0, height=0, frame=null, whole=null, fitted=null
  let scale=1, cx=0, cy=0, mode='cutout', backdrop='grid', peek=false
  let hover=null, gesturePane=null, paintFrame=0

  function drawHatch(pane) {
    const {canvas,hatch,mask}=data.get(pane)
    if (!mask || peek || mode!=='overlay') {hatch.clear();return}
    hatch.draw({width:pane.clientWidth,height:pane.clientHeight,
      x:pane.clientWidth/2-cx*scale,y:pane.clientHeight/2-cy*scale,
      scale,w:canvas.width,h:canvas.height,preview:mask})
  }
  function paint(pane) {
    const item=data.get(pane), {mask,canvas,hatch,note}=item
    const view=peek?'original':mode
    const original=view==='original'||view==='overlay'
    const shown=!!mask || view==='original'
    canvas.hidden=!shown
    note.hidden=shown || !note.textContent
    if (!shown) {
      if (canvas.width) canvas.width=canvas.height=0
      item.paintedView=null
      hatch.reset()
      return
    }
    const paintedMask=original ? null : mask
    if (canvas.width!==width || canvas.height!==height) {
      canvas.width=width;canvas.height=height
    } else if (item.paintedView===view && item.paintedMask===paintedMask) {
      drawHatch(pane)
      return
    }
    item.paintedView=view;item.paintedMask=paintedMask
    const context=canvas.getContext('2d')
    const w=canvas.width,h=canvas.height
    context.clearRect(0,0,w,h)
    if (original) {
      context.drawImage(source,0,0)
      drawHatch(pane)
      return
    }
    const plane=context.createImageData(w,h),rgba=plane.data
    for (let i=0,j=0;i<mask.length;i++,j+=4) {
      if (view==='mask') {
        rgba[j]=rgba[j+1]=rgba[j+2]=mask[i]
        rgba[j+3]=255
      } else rgba[j+3]=mask[i]
    }
    context.putImageData(plane,0,0)
    if (view!=='mask') {
      context.globalCompositeOperation='source-in'
      context.drawImage(source,0,0)
      context.globalCompositeOperation='source-over'
    }
    drawHatch(pane)
  }

  function syncChoice(pane) {
    const {choice,mask,selectable}=data.get(pane)
    choice.disabled=!mask || !selectable || repaint.has(pane)
  }

  function paintVisible() {
    paintFrame=0
    // Four native canvases can exceed a frame even after the worker has
    // returned. Yield between proofs and gate choice on the pixels shown.
    const deadline=performance.now()+8
    for (const pane of repaint) {
      repaint.delete(pane)
      paint(pane)
      syncChoice(pane)
      if (performance.now()>=deadline) break
    }
    if (repaint.size) paintFrame=requestAnimationFrame(paintVisible)
  }

  function schedulePaint(pane) {
    repaint.add(pane)
    syncChoice(pane)
    if (!paintFrame) paintFrame=requestAnimationFrame(paintVisible)
  }

  function showMode(next,temporary=false) {
    mode=next
    peek=temporary
    for (const el of modes) el.setAttribute('aria-pressed',String(el.dataset.cvMode===(peek?'original':mode)))
    control('peek').setAttribute('aria-pressed',String(peek))
    for (const pane of panes) schedulePaint(pane)
  }
  function background(value) {
    backdrop=value
    dialog.dataset.backdrop=value
    for (const b of swatches) b.setAttribute('aria-pressed',String(b.dataset.cvBg===value))
  }
  function bounds(region) {
    if (!region) return whole
    let l=width,t=height,r=0,b=0
    for (let i=0;i<region.length;i++) if (region[i]) {
      const x=i%width,y=Math.floor(i/width)
      l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x+1);b=Math.max(b,y+1)
    }
    if (l>=r || t>=b) return whole
    const pad=Math.max(8,Math.ceil(.12*Math.max(r-l,b-t)))
    l=Math.max(0,l-pad);r=Math.min(width,r+pad)
    t=Math.max(0,t-pad);b=Math.min(height,b+pad)
    return {x:(l+r)/2,y:(t+b)/2,w:r-l,h:b-t}
  }
  function fitScale(box) {
    return Math.max(.0001,Math.min(...panes.map(p=>Math.min((p.clientWidth-10)/box.w,(p.clientHeight-10)/box.h))))
  }
  function crosshair() {
    const x=hover ? cx+hover.x/scale : -1, y=hover ? cy+hover.y/scale : -1
    const visible=!touches.size && x>=0 && x<width && y>=0 && y<height
    control('coords').textContent=visible?'x '+Math.floor(x)+' · y '+Math.floor(y):''
    for (const pane of panes) {
      const {cross}=data.get(pane)
      cross.hidden=!visible
      if (visible) cross.style.transform='translate('+hover.x+'px,'+hover.y+'px)'
    }
  }
  function move() {
    if (!panes.length) return
    cx=clamp(cx,0,width);cy=clamp(cy,0,height)
    const transform='translate('+(-cx*scale)+'px,'+(-cy*scale)+'px) scale('+scale+')'
    for (const pane of panes) {
      const {canvas}=data.get(pane)
      canvas.style.transform=transform
      canvas.style.imageRendering=scale>=1?'pixelated':'auto'
      canvas.style.backgroundSize=(20/scale)+'px '+(20/scale)+'px'
      if (!peek && mode==='overlay' && !repaint.has(pane)) drawHatch(pane)
    }
    control('zoom').value=Number((scale*100).toFixed(scale<.1?1:0))+'%'
    control('minus').disabled=scale<=Math.min(.10,fitScale(whole))
    control('plus').disabled=scale>=Math.max(64,fitScale(frame))
    crosshair()
  }
  function fit(box=frame) {
    if (!panes.length) return
    fitted=box
    scale=fitScale(box);cx=box.x;cy=box.y
    hover=null
    move()
  }
  function zoom(value,anchor={x:0,y:0},dest=anchor) {
    if (!panes.length) return
    fitted=null
    const prev=scale
    scale=clamp(value,Math.min(.1,fitScale(whole)),Math.max(64,fitScale(frame)))
    cx+=anchor.x/prev-dest.x/scale
    cy+=anchor.y/prev-dest.y/scale
    move()
  }
  function point(e,pane) {
    const b=pane.getBoundingClientRect()
    return {x:e.clientX-b.left-b.width/2,y:e.clientY-b.top-b.height/2}
  }
  function gesture() {
    const [a,b]=touches.values()
    if (!b) return {mid:a,span:1}
    return {mid:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},span:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))}
  }
  function wire(pane) {
    pane.addEventListener('wheel',e=>{
      e.preventDefault()
      const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?pane.clientHeight:1)
      hover=point(e,pane)
      zoom(scale*Math.exp(clamp(-delta*(e.ctrlKey ? .012 : .0025),-.7,.7)),hover)
    },{passive:false})
    pane.addEventListener('dblclick',()=>fit())
    pane.addEventListener('pointerdown',e=>{
      if (e.button!==0 || touches.size>=2 || (gesturePane && gesturePane!==pane)) return
      e.preventDefault()
      pane.focus({preventScroll:true})
      pane.setPointerCapture(e.pointerId)
      gesturePane=pane
      touches.set(e.pointerId,point(e,pane))
      hover=null;crosshair()
    })
    pane.addEventListener('pointermove',e=>{
      const p=point(e,pane)
      if (!touches.has(e.pointerId)) {
        if (!touches.size && e.pointerType!=='touch') {hover=p;crosshair()}
        return
      }
      const before=gesture()
      touches.set(e.pointerId,p)
      const after=gesture()
      zoom(scale*after.span/before.span,before.mid,after.mid)
    })
    for (const name of ['pointerup','pointercancel','lostpointercapture']) pane.addEventListener(name,e=>{
      if (!touches.delete(e.pointerId)) return
      if (!touches.size) gesturePane=null
      crosshair()
    })
    pane.addEventListener('pointerleave',()=>{hover=null;crosshair()})
    pane.addEventListener('keydown',e=>{
      if (e.ctrlKey||e.altKey||e.metaKey) return
      const delta=(e.shiftKey?96:28)/scale
      switch(e.key) {
        case 'ArrowLeft': cx-=delta;break
        case 'ArrowRight': cx+=delta;break
        case 'ArrowUp': cy-=delta;break
        case 'ArrowDown': cy+=delta;break
        case ' ': e.preventDefault();if(!peek)showMode(mode,true);return
        default:return
      }
      e.preventDefault();fitted=null;hover=null;move()
    })
    pane.addEventListener('blur',release)
  }
  function release() {if(peek)showMode(mode)}
  const actions={
    minus:()=>zoom(scale/1.4),plus:()=>zoom(scale*1.4),native:()=>zoom(1),
    fit:()=>fit(),whole:()=>fit(whole)
  }
  for (const [key,handler] of Object.entries(actions)) control(key).addEventListener('click',handler)
  for (const b of modes) b.addEventListener('click',()=>showMode(b.dataset.cvMode))
  for (const b of swatches) b.addEventListener('click',()=>background(b.dataset.cvBg))
  const hold=control('peek')
  hold.addEventListener('pointerdown',e=>{
    if (e.button!==0) return
    e.preventDefault()
    hold.focus({preventScroll:true})
    hold.setPointerCapture(e.pointerId)
    showMode(mode,true)
  })
  for(const name of ['pointerup','pointercancel','lostpointercapture','blur'])hold.addEventListener(name,release)
  hold.addEventListener('keydown',e=>{
    if (e.key===' '||e.key==='Enter') {e.preventDefault();if(!peek)showMode(mode,true)}
  })
  dialog.addEventListener('keyup',e=>{if (e.key===' '||e.key==='Enter')release()})
  dialog.addEventListener('keydown',e=>{
    if (e.ctrlKey||e.metaKey||e.altKey||e.target.matches('input,select,textarea')) return
    const action={'+':'plus','=':'plus','-':'minus','0':'fit','1':'native'}[e.key]
    if (action) {e.preventDefault();actions[action]()}
  })
  window.addEventListener('blur',()=>{if (source) {release();clearPointers();crosshair()}})
  dialog.addEventListener('pointerdown',e=>{if(refs?.open&&!refs.contains(e.target))refs.open=false})
  const observer=new ResizeObserver(()=>{
    if (dialog.open) {if (fitted) fit(fitted); else move()}
  })

  function clearPointers() {
    const pane=gesturePane, pointers=[...touches.keys()]
    touches.clear()
    gesturePane=hover=null
    for (const id of pointers) if (pane?.hasPointerCapture(id)) pane.releasePointerCapture(id)
  }

  function close() {
    observer.disconnect()
    clearPointers()
    cancelAnimationFrame(paintFrame)
    paintFrame=0
    repaint.clear()
    if (refs) refs.open=false
    for (const pane of panes) {
      const {canvas,hatch}=data.get(pane)
      canvas.width=canvas.height=0
      hatch.reset()
    }
    fitted=frame=whole=source=null
    results.clear()
    panes=[];peek=false
    board.replaceChildren()
  }

  function makePane({id,name}) {
    const card=document.createElement('article')
    card.className='model-result';card.dataset.modelId=id
    const title=document.createElement('h3')
    title.textContent=name
    const pane=document.createElement('div')
    pane.className='cv-pane';pane.tabIndex=0
    pane.setAttribute('role','group')
    pane.setAttribute('aria-label',name)
    pane.setAttribute('aria-describedby','cvHelp')
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=0
    canvas.setAttribute('aria-hidden','true');canvas.hidden=true
    const hatchCanvas=document.createElement('canvas')
    hatchCanvas.className='cv-hatch';hatchCanvas.setAttribute('aria-hidden','true')
    const hatch=createHatch(hatchCanvas)
    const cross=document.createElement('span')
    cross.className='cv-cross';cross.hidden=true
    cross.innerHTML='<svg aria-hidden="true" viewBox="0 0 20 20"><path d="M0 10h7m6 0h7M10 0v7m0 6v7"/></svg>'
    const note=document.createElement('p')
    note.className='missing';note.textContent='Not run for this input yet.'
    const choice=document.createElement('button')
    choice.type='button';choice.dataset.modelId=id;choice.textContent='Use this result';choice.disabled=true
    choice.setAttribute('aria-label','Use this result · '+name)
    choice.addEventListener('click',()=>onChoose(id))
    pane.append(canvas,hatchCanvas,cross,note)
    card.append(title,pane,choice)
    data.set(pane,{canvas,hatch,cross,note,choice,mask:null,selectable:false,paintedView:null,paintedMask:null})
    results.set(id,pane)
    wire(pane)
    return card
  }

  return {
    open(image,region,models) {
      close()
      source=image
      width=image.naturalWidth||image.width
      height=image.naturalHeight||image.height
      whole={x:width/2,y:height/2,w:width,h:height}
      frame=bounds(region)
      board.append(...models.map(makePane))
      board.style.setProperty('--cv-columns',String(clamp(models.length,1,4)))
      panes=[...results.values()]
      control('whole').hidden=!region
      control('zoom').value='—'
      for (const key of Object.keys(actions)) control(key).disabled=!panes.length
      for (const pane of panes) observer.observe(pane)
      background(backdrop)
      showMode('cutout')
      dialog.scrollTop=0
      fit()
    },
    update(id,{mask,status,error,selectable}={}) {
      const pane=results.get(id)
      if (!pane) return
      if (mask != null && (!(mask instanceof Uint8Array) || mask.length!==width*height)) {
        throw new RangeError('The comparison mask must match the original image dimensions.')
      }
      const item=data.get(pane)
      const changed=mask!==undefined && item.mask!==mask
      if (changed) {
        item.mask=mask
        item.paintedMask=null
        item.hatch.reset()
      }
      if (status!==undefined || error!==undefined) {
        const message=error || status || ''
        if (item.note.textContent!==message) item.note.textContent=message
        item.note.classList.toggle('failure',!!error)
        item.note.hidden=!message || !!item.mask || peek || mode==='original'
      }
      if (selectable!==undefined) item.selectable=selectable
      if (changed) schedulePaint(pane)
      else syncChoice(pane)
    },
    close,
  }
}
