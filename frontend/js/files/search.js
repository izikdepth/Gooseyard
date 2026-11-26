export function openQuickSearch(project, editor) {
  const existing=document.querySelector('#quick-search');if(existing){existing.remove();return} 
  const backdrop=document.createElement('div');backdrop.id='quick-search';backdrop.className='command-palette-backdrop';
  const panel=document.createElement('div');panel.className='command-palette';panel.innerHTML='<input aria-label="Quick open file" placeholder="Quick open — fuzzy file search" /><div class="command-results"></div>';backdrop.append(panel);document.body.append(backdrop);
  const input=panel.querySelector('input'),results=panel.querySelector('.command-results');
  function render(query=''){const q=query.toLowerCase();results.replaceChildren();const matches=(project.tree?.files||[]).filter(f=>f.path.toLowerCase().includes(q)).slice(0,30);for(const file of matches){const button=document.createElement('button');button.type='button';button.textContent=file.path;button.onclick=()=>{backdrop.remove();editor.openFile(project,file,true);editor.showFile(file)};results.append(button)}if(!matches.length){const empty=document.createElement('div');empty.className='command-empty';empty.textContent='No files found';results.append(empty)}}
  input.oninput=()=>render(input.value);backdrop.onclick=e=>{if(e.target===backdrop)backdrop.remove()};backdrop.onkeydown=e=>{if(e.key==='Escape')backdrop.remove()};render();input.focus();
}
export function searchFiles(project,query,replace) {const found=[];for(const file of project.tree?.files||[]){const lines=file.content.split('\n');lines.forEach((line,index)=>{if(line.toLowerCase().includes(query.toLowerCase()))found.push({path:file.path,line:index+1,text:replace?line.replace(new RegExp(query,'gi'),replace):line})})}return found}
