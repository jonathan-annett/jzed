import{c as e,ht as t,l as n,u as r}from"./editor-F5e4Bgd7.js";var i=80,a=e=>t(e,i),o=e=>`
h2 { font-size: 16px; }
.body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.name { margin: 0 0 2px; font-weight: 600; }
.muted { color: ${e.muted}; }
.bad { color: ${e.bad}; font-weight: 600; }
ul { margin: 0 0 8px; padding-left: 20px; overflow-wrap: anywhere; }
.footer { justify-content: flex-end; }
`;function s(e,t){let n=zed.getService(`config`);return r({label:e,dark:n.getEditorTheme(String(n.getPreference(`editorTheme`)))?.dark??!0,style:e=>o(e)+(t.style?.(e)??``),onEscape:t.onEscape,onClose:t.onClose})}function c(){let e=document.querySelector(`#phrase`);e?e.focus():zed.getService(`editor`).getActiveEditor().focus()}function l({title:t,about:r,confirm:i,id:a,danger:o}){return new Promise(c=>{let l=!1,u=s(t,{style:e=>o?`#${a}-confirm { color: ${e.bad}; border-color: ${e.bad}; font-weight: 600; }`:``,onEscape:()=>u.close(),onClose:()=>c(l)}),d=e(i,()=>{l=!0,u.close()},{id:a+`-confirm`,disabled:``});setTimeout(()=>d.disabled=!1,500);let f=e(`Cancel`,()=>u.close(),{id:a+`-cancel`});u.dialog.append(n(`h2`,{},t),n(`div`,{class:`body`,id:`about`},...r),n(`div`,{class:`footer`},d,f)),u.dialog.setAttribute(`aria-describedby`,`about`),u.dialog.addEventListener(`click`,e=>{let t=u.dialog.getBoundingClientRect();e.isTrusted&&e.target===u.dialog&&e.detail>0&&(e.clientX<t.left||e.clientX>t.right||e.clientY<t.top||e.clientY>t.bottom)&&u.close()}),f.focus()})}export{a as i,s as n,c as r,l as t};