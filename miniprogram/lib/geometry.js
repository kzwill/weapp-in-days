'use strict'

// 编辑坐标始终对应用户看到的已旋转图像，显示比例仅用于触摸换算。
const cardRatio=85.60/53.98
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v))
const round=v=>Math.max(1,Math.round(v))
const rect=(x,y,w,h)=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]
function fit(width,height,edge=4096,area=8000000) {
  const scale=Math.min(1,edge/Math.max(width,height),Math.sqrt(area/(width*height)))
  return {width:round(width*scale),height:round(height*scale)}
}
function frame(w,h,ratio=0) {
  const width=ratio?Math.min(w,h*ratio):w
  const height=ratio?width/ratio:h
  return rect((w-width)/2,(h-height)/2,width,height)
}
function convex(points) {
  return points.every(([x,y],i)=>{
    const [a,b]=points[(i+1)%4], [c,d]=points[(i+2)%4]
    return (a-x)*(d-b)-(b-y)*(c-a)>1
  })
}
function move(points,w,h,index,dx,dy,ratio,card) {
  const min=Math.min(24,w/4,h/4)
  if (index<0) {
    const xs=points.map(a=>a[0]),ys=points.map(a=>a[1])
    const x=clamp(dx,-Math.min(...xs),w-Math.max(...xs))
    const y=clamp(dy,-Math.min(...ys),h-Math.max(...ys))
    return points.map(([a,b])=>[a+x,b+y])
  }
  const [x,y]=points[index]
  if (card) {
    const next=points.slice()
    next[index]=[clamp(x+dx,0,w),clamp(y+dy,0,h)]
    return convex(next)?next:points
  }
  const [a,b]=points[(index+2)%4]
  const sx=index===0||index===3?-1:1,sy=index<2?-1:1
  const maxW=sx<0?a:w-a,maxH=sy<0?b:h-b
  let width=clamp(sx*(x+dx-a),min,maxW)
  let height=clamp(sy*(y+dy-b),min,maxH)
  if (ratio) {
    width=Math.min(Math.abs(dx)>Math.abs(dy)?width:height*ratio,maxW,maxH*ratio)
    height=width/ratio
  }
  return rect(sx<0?a-width:a,sy<0?b-height:b,width,height)
}
function scaleFrame(points,w,h,scale) {
  const cx=points.reduce((sum,p)=>sum+p[0],0)/4
  const cy=points.reduce((sum,p)=>sum+p[1],0)/4
  for (const [x,y] of points) {
    if (x!==cx) scale=Math.min(scale,(x<cx?cx:w-cx)/Math.abs(x-cx))
    if (y!==cy) scale=Math.min(scale,(y<cy?cy:h-cy)/Math.abs(y-cy))
  }
  const next=points.map(([x,y])=>[cx+(x-cx)*scale,cy+(y-cy)*scale])
  return convex(next)?next:points
}

// x、y 是取景区左上角在已转正原图中的位置。两指中心下的像素随手指移动。
const maxZoom=5
function zoomView(file,view,ratio,from,to=from) {
  const zoom=clamp(Math.round(ratio*100)/100,1,maxZoom)
  const x=view.x+from[0]/view.zoom-to[0]/zoom
  const y=view.y+from[1]/view.zoom-to[1]/zoom
  return {zoom,x:clamp(x,0,file.width-file.width/zoom),y:clamp(y,0,file.height-file.height/zoom)}
}
function sourcePoints(frame,view) {
  return frame.map(([x,y])=>[view.x+x/view.zoom,view.y+y/view.zoom])
}

// 单位正方形到四角的单应矩阵，按输出像素反向采样，无需上传证件。
function homography(points) {
  const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]]=points
  const a=x1-x2,b=x3-x2,c=x0-x1+x2-x3
  const d=y1-y2,e=y3-y2,f=y0-y1+y2-y3
  const det=a*e-b*d
  if (!convex(points) || !det) throw Error('请将四角对齐证件边缘')
  const g=(c*e-b*f)/det,h=(a*f-c*d)/det
  return [x1-x0+g*x1,x3-x0+h*x3,x0,y1-y0+g*y1,y3-y0+h*y3,y0,g,h]
}
function rectify(input,output,points) {
  const [a,b,c,d,e,f,g,h]=homography(points)
  const {data:src,width:w,height:k}=input
  const {data:dst,width,height}=output
  let to=0
  for (let j=0;j<height;j++) {
    const v=(j+.5)/height
    for (let i=0;i<width;i++) {
      const u=(i+.5)/width,z=1+g*u+h*v
      const x=clamp((a*u+b*v+c)/z-.5,0,w-1),y=clamp((d*u+e*v+f)/z-.5,0,k-1)
      const l=Math.floor(x),t=Math.floor(y),fx=x-l,fy=y-t
      const p=4*(t*w+l),q=l<w-1?p+4:p,down=t<k-1?4*w:0
      for (let ch=0;ch<3;ch++) {
        const left=p+ch,right=q+ch
        dst[to++]=(1-fy)*((1-fx)*src[left]+fx*src[right])+fy*((1-fx)*src[left+down]+fx*src[right+down])
      }
      dst[to++]=255
    }
  }
}
function layout(items,mode,gap) {
  const vertical=mode==='vertical'
  const grid=mode==='grid'
  const columns=items.length<=4?2:3
  const edge=Math.min(2048,Math.max(...items.map(a=>vertical?a.width:a.height)))
  let width=0,height=0
  const cells=items.map(({width:w,height:h},i)=>{
    if (grid) {
      const size=Math.min(edge,1024),s=Math.min(size/w,size/h)
      const x=(size+gap)*(i%columns),y=(size+gap)*Math.floor(i/columns)
      width=Math.max(width,x+size)
      height=Math.max(height,y+size)
      return {x:x+(size-w*s)/2,y:y+(size-h*s)/2,w:w*s,h:h*s}
    }
    const cell=vertical?{x:0,y:i?height+gap:0,w:edge,h:round(h*edge/w)}:
      {x:i?width+gap:0,y:0,w:round(w*edge/h),h:edge}
    width=cell.x+cell.w
    height=cell.y+cell.h
    return cell
  })
  const size=fit(width,height)
  return {...size,cells:cells.map(({x,y,w,h})=>{
    const left=Math.round(x*size.width/width),top=Math.round(y*size.height/height)
    return {x:left,y:top,w:round((x+w)*size.width/width-left),h:round((y+h)*size.height/height-top)}
  })}
}
module.exports={cardRatio,fit,round,frame,move,scaleFrame,maxZoom,zoomView,sourcePoints,homography,rectify,layout}
