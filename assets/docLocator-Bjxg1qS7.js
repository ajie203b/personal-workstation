const e=["epub","docx","pptx","txt","html"];function n(t,r){return t.kind==="pdf"?`p${r.page??1}`:e.includes(t.kind)?`f${r.blockIdx??0}`:`b${r.blockIdx??0}`}export{e as F,n as a};
