/* 摆位台和验收窗口共用。所有标注坐标都相对于整张 PNG，而不是外部画布。 */
const LayerMotion = (() => {
  const ns = 'http://www.w3.org/2000/svg';
  let serial = 0;
  function svg(doc, tag, attrs) {
    const node = doc.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  }
  function validRig(r) {
    const path = (p, n) => Array.isArray(p) && p.length >= n && p.length <= 512 &&
      p.every(v => Array.isArray(v) && v.length === 2 && v.every(k => Number.isFinite(k) && k >= 0 && k <= 1));
    if (!r || !path(r.bone, 2) || !path(r.outline, 3)) return false;
    const area = r.outline.reduce((s, [x,y], i, a) => {
      const [u,v] = a[(i+1)%a.length]; return s+x*v-y*u;
    }, 0);
    return Math.abs(area) > .00001 && r.bone.some(([x,y]) =>
      Math.hypot(x-r.bone[0][0], y-r.bone[0][1]) > .002);
  }
  function normalize(m) {
    const type = ['float','pulse','rotate','ribbon'].includes(m?.type) ? m.type : 'none';
    const rig = validRig(m?.rig) ? m.rig : null;
    return {type: type === 'ribbon' && !rig ? 'none' : type, ...(rig ? {rig} : {}),
      ...(rig && m.glow === true ? {glow:true} : {})};
  }
  function segments(points, h, closed) {
    const list = [];
    let length = 0;
    for (let i=0; i < points.length-(closed ? 0 : 1); i++) {
      const [x, y] = points[i], [u,v] = points[(i+1)%points.length];
      const dx=u-x, dy=(v-y)*h, len=Math.hypot(dx,dy);
      if (len) { list.push({x,y:y*h,dx,dy,len,start:length}); length+=len; }
    }
    return {list,length};
  }
  function projection(x,y,s) {
    return Math.max(0, Math.min(1, ((x-s.x)*s.dx+(y-s.y)*s.dy)/(s.len*s.len)));
  }
  // 在低分辨率透明度图上只搜附近边缘，远离边缘的手绘分区不吸附。
  function edgeGuide(im) {
    const c=im.ownerDocument.createElement('canvas'), ratio=Math.min(1,512/Math.max(im.naturalWidth,im.naturalHeight));
    c.width=Math.max(1,Math.round(im.naturalWidth*ratio)); c.height=Math.max(1,Math.round(im.naturalHeight*ratio));
    const w=c.width,h=c.height, ctx=c.getContext('2d');
    ctx.drawImage(im,0,0,w,h);
    let data;
    try { data=ctx.getImageData(0,0,w,h).data; } catch { return null; }
    const solid=(x,y)=>x>=0&&x<w&&y>=0&&y<h&&data[4*(y*w+x)+3]>=48;
    return ([u,v])=>{
      const px=u*w-.5, py=v*h-.5;
      let best=16, bx=px, by=py;
      for(let y=Math.max(0,Math.ceil(py-4));y<=Math.min(h-1,py+4);y++)
        for(let x=Math.max(0,Math.ceil(px-4));x<=Math.min(w-1,px+4);x++) {
          const d=(x-px)**2+(y-py)**2;
          if(d<best&&solid(x,y)&&!(solid(x-1,y)&&solid(x+1,y)&&solid(x,y-1)&&solid(x,y+1))) {
            best=d;bx=x;by=y;
          }
        }
      return [u+.7*(bx-px)/w,v+.7*(by-py)/h];
    };
  }
  function refineRig(rig,h,snap) {
    function smooth(raw,closed) {
      if(raw.length<(closed?3:2)) return raw;
      const dist=(a,b)=>Math.hypot(a[0]-b[0],(a[1]-b[1])*h);
      const mix=(a,b,t)=>a.map((x,k)=>x+(b[k]-x)*t);
      let p=closed&&snap ? raw.map(snap) : raw;
      // 限制修正距离：消掉密集抖点，但不拉直故意画出的长弯或削掉尖端。
      for(let pass=0;pass<2;pass++) p=p.map((v,i)=>{
        if(!closed&&(i===0||i===p.length-1)) return v;
        const a=p[(i+p.length-1)%p.length],b=p[(i+1)%p.length];
        const t=dist(a,v)/(dist(a,v)+dist(v,b)||1), mid=mix(a,b,t);
        return mix(v,mid,Math.min(.45,.0025/(dist(v,mid)||1)));
      });
      const out=[];
      p.forEach((v,i)=>{
        if(!closed&&(i===0||i===p.length-1)) {out.push(v);return;}
        const a=p[(i+p.length-1)%p.length],b=p[(i+1)%p.length];
        const start=mix(v,a,Math.min(.4,.012/(dist(v,a)||1)));
        const end=mix(v,b,Math.min(.4,.012/(dist(v,b)||1)));
        for(const t of [0,.5,1]) out.push(mix(mix(start,v,t),mix(v,end,t),t));
      });
      return out;
    }
    return {bone:smooth(rig.bone,false),outline:smooth(rig.outline,true)};
  }
  // 预烘两张位移场：每个点投影到最近骨段，按弧长排相位，位移沿该段法线。
  // 轮廓外留一个波幅的采样带，移动的边缘才能采到原图，不会被静态轮廓裁掉。
  function fields(doc, h, rig, pad) {
    const bone=segments(rig.bone,h,false), outline=segments(rig.outline,h,true).list;
    const ww=1+2*pad, hh=h+2*pad, density=160/Math.max(ww,hh);
    const c=doc.createElement('canvas');
    c.width=Math.max(2,Math.ceil(ww*density)); c.height=Math.max(2,Math.ceil(hh*density));
    const ctx=c.getContext('2d'), maps=[0,1].map(()=>ctx.createImageData(c.width,c.height));
    for(let j=0;j<c.height;j++) for(let i=0;i<c.width;i++) {
      const x=(i+.5)*ww/c.width-pad, y=(j+.5)*hh/c.height-pad;
      let inside=false, edge=Infinity;
      for(const s of outline) {
        if ((s.y>y)!==(s.y+s.dy>y) && x<s.x+(y-s.y)*s.dx/s.dy) inside=!inside;
        const t=projection(x,y,s);
        edge=Math.min(edge,(x-s.x-t*s.dx)**2+(y-s.y-t*s.dy)**2);
      }
      let nx=0, ny=0, tail=0;
      const weight=inside ? 1 : Math.max(0,1-Math.sqrt(edge)/pad);
      if(weight) {
        let best=Infinity;
        for(const s of bone.list) {
          const t=projection(x,y,s), d=(x-s.x-t*s.dx)**2+(y-s.y-t*s.dy)**2;
          if(d>=best) continue;
          best=d;
          const along=(s.start+t*s.len)/bone.length, amp=weight*Math.sin(along*Math.PI/2);
          nx=-s.dy/s.len*amp; ny=s.dx/s.len*amp;
          // 从中段到尾端连续交接同一阵风，而非沿骨线平铺等距波峰。
          tail=along*along*(3-2*along);
        }
      }
      const idx=4*(j*c.width+i);
      for(let k=0;k<2;k++) {
        const a=maps[k].data, v=k ? tail : 1-tail;
        a[idx]=127.5*(1+nx*v); a[idx+1]=127.5*(1+ny*v); a[idx+3]=255;
      }
    }
    return maps.map(m=>{ctx.putImageData(m,0,0);return c.toDataURL();});
  }
  // 丝带和单独叠放的线光层使用同一个风场时钟。
  function ribbonClock(layerId) {
    let seed=2166136261;
    for(const ch of layerId) seed=Math.imul(seed^ch.codePointAt(0),16777619);
    const tempo=.8+.4*(seed&65535)/65535, lead=8*(seed>>>16)/65535;
    function breeze(t) {
      const gust=.65+.23*Math.sin(.57*t)+.12*Math.sin(.93*t+.7);
      return gust*Math.sin(1.62*t+.65*Math.sin(.71*t)+.28*Math.sin(1.11*t));
    }
    return ms=>{
      const t=ms/1000*tempo+lead, body=breeze(t);
      return {body,tail:.78*breeze(t-.52)+.22*breeze(t-.94),scale:1+.012*body*body};
    };
  }
  function ribbon(im, rig, layerId) {
    const doc=im.ownerDocument, h=im.naturalHeight/im.naturalWidth, id='wave'+(++serial);
    rig=refineRig(rig,h,edgeGuide(im));
    const root=svg(doc,'svg',{viewBox:`0 0 1 ${h}`,role:'img','aria-label':im.alt});
    root.style.cssText=im.style.cssText; root.style.aspectRatio=`1 / ${h}`; root.style.overflow='visible';
    // 位移滤镜先在较密的像素网格取样，再由合成层缩回原位，避免斜边逐像素跳动。
    const sampleScale=Math.max(1,2/(doc.defaultView.devicePixelRatio || 1));
    if(sampleScale>1) {
      root.style.width=`calc(${im.style.width} * ${sampleScale})`;
      root.style.transformOrigin='0 0';
      root.style.transform=`scale(${1/sampleScale})`;
      root.style.willChange='transform';
    }
    const amp=Math.min(.014,h*.055), pad=amp*2;
    const box={x:-pad,y:-pad,width:1+2*pad,height:h+2*pad};
    const filter=svg(doc,'filter',{id,...box,filterUnits:'userSpaceOnUse',primitiveUnits:'userSpaceOnUse','color-interpolation-filters':'sRGB'});
    const mixers=[];
    fields(doc,h,rig,pad).forEach((src,k)=>{
      filter.append(svg(doc,'feImage',{...box,href:src,preserveAspectRatio:'none',result:'field'+k}));
      const transfer=svg(doc,'feComponentTransfer',{in:'field'+k,result:'mix'+k,...box});
      const channels=['R','G'].map(ch=>svg(doc,'feFunc'+ch,{type:'linear',slope:0,intercept:.25}));
      transfer.append(...channels);filter.append(transfer);mixers.push(channels);
    });
    filter.append(svg(doc,'feComposite',{in:'mix0',in2:'mix1',operator:'arithmetic',k2:1,k3:1,...box,result:'wave'}));
    filter.append(svg(doc,'feDisplacementMap',{in:'SourceGraphic',in2:'wave',scale:amp*4*.88,xChannelSelector:'R',yChannelSelector:'G',...box}));
    const image=svg(doc,'image',{href:im.src,width:1,height:h,filter:`url(#${id})`});
    const swell=svg(doc,'g',{});
    swell.append(image);root.append(filter,swell);im.replaceWith(root);
    const [ax,ay]=rig.bone[0];
    const win=doc.defaultView;
    // 按保存的图层身份错开风速和起风时机，不依赖绘制顺序或每帧随机数。
    const clock=ribbonClock(layerId);
    function frame(ms) {
      if(!root.isConnected || win.closed) return;
      const {body,tail,scale}=clock(ms);
      swell.setAttribute('transform',`matrix(${scale} 0 0 ${scale} ${ax*(1-scale)} ${ay*h*(1-scale)})`);
      [body,tail].forEach((v,k)=>{
        for(const ch of mixers[k]) {
          ch.setAttribute('slope',v*.5);ch.setAttribute('intercept',.25-v*.25);
        }
      });
      win.requestAnimationFrame(frame);
    }
    frame(0);
  }
  function play(im, layer) {
    const m=normalize(layer.motion);
    if(m.type==='pulse'||m.type==='rotate') {
      const box=layer.content_box;
      if(Array.isArray(box)&&box.length===4 && layer.src_size?.every(v=>v>0)) {
        im.style.transformOrigin=`${(box[0]+box[2]/2)/layer.src_size[0]*100}% ${(box[1]+box[3]/2)/layer.src_size[1]*100}%`;
      }
    }
    if(m.type==='float') {
      // 两轴错开四分之一周期，横向折返时纵向仍在移动。
      const orbit=Array.from({length:65},(_,i)=>{
        const angle=(i%64)*Math.PI/32;
        return {transform:`translate(${1.7*Math.sin(angle)}px,${1.1*Math.cos(angle)}px)`};
      });
      im.animate(orbit,{duration:5400,easing:'linear',iterations:Infinity});
    } else if(m.type==='pulse') {
      const rest=2240, rise=600, fall=840, cycle=rest+rise+fall;
      im.animate([{transform:'scale(1)',offset:0},{transform:'scale(1)',offset:rest/cycle,easing:'ease-out'},
        {transform:'scale(1.055)',offset:(rest+rise)/cycle,easing:'ease-in-out'},{transform:'scale(1)',offset:1}],
        {duration:cycle,iterations:Infinity});
    } else if(m.type==='rotate') {
      im.animate([{transform:'rotate(0turn)'},{transform:'rotate(1turn)'}],
        {duration:4000,easing:'linear',iterations:Infinity});
    } else if(m.type==='ribbon') {
      im.decode().then(()=>{if(im.isConnected) ribbon(im,m.rig,layer.id);}).catch(()=>{});
    }
  }
  return {normalize,validRig,edgeGuide,refineRig,ribbonClock,play};
})();
