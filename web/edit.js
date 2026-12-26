// Actions and transfer highlights on the configured violin columns.
(function () {
  'use strict';
  const X=window.TX, {$,esc}=X;
  let bar,hideBtn,controls,ghost;
  X.picked = new Set();
  const safely = (fn) => {
    try {
      return fn();
    } catch (error) {
      X.toast(error.message);
    }
  };
  function init() {
    bar = $('v-merge');
    hideBtn = $('v-hide');
    controls = document.createElement('div');
    controls.className = 'tree-actions';
    controls.id = 'v-actions';
    controls.hidden = true;
    hideBtn.replaceWith(controls);
    controls.appendChild(hideBtn);
    hideBtn.hidden = false;
    controls.insertAdjacentHTML(
      'afterbegin',
      `<button type="button" class="quiet-btn" data-hide-node title="Hide, keeping its share" aria-label="Hide violin">${X.visibilityIcon(true)}</button>`,
    );
    ghost = document.createElement('div');
    ghost.className = 'lift-ghost';
    ghost.hidden = true;
    $('violins').appendChild(ghost);
    controls.onclick = (e) => {
      if (!e.target.closest('button')) return;
      const id = hideBtn.dataset.id;
      showHide(null, true);
      safely(() => (e.target.closest('[data-hide-node]') ? X.layout.hide(id) : X.layout.remove([id])));
    };
    bar.onclick = (e) => {
      const action = e.target.closest('[data-do]')?.dataset.do;
      if (action === 'merge')
        safely(() => {
          X.layout.merge([...X.picked], bar.querySelector('[data-name]').value);
          clearPicked();
        });
      else if (action === 'earlier' || action === 'later') {
        const to = siblingStep(action);
        if (to) {
          safely(() => X.layout.dropSelection(X.picked,to.parent,to.before));
          const next = bar.querySelector(`[data-do="${action}"]:enabled`) || bar.querySelector('[data-do]:enabled');
          next?.focus();
        }
      } else if (action === 'remove') removePicked();
      else if (action === 'cancel') clearPicked();
    };
    X.on('layout', () => {
      controls.hidden = true;
      for (const id of [...X.picked]) if (!X.layout.shown(id)) X.picked.delete(id);
      syncBar();
    });
  }
  function sideHeads() {
    return ['left','right'].map(side=>'<span>'+X.glyph(side,X.T[side],side+' · '+(X.sideNames(side)||'No dataset'))+'</span>').join('');
  }
  function cells(values) {
    return [0,1].map(i=>'<span class="pct">'+(Number.isFinite(values?.[i]) ?
      X.phaseStats.format(values[i],X.S.mode) : '—')+'</span>').join('');
  }
  function highlight(ids, returns=false) {
    const cols=X.violins.G?.p.cols || [], owners=new Set(ids), ancestors=new Set();
    for(const owner of owners)
      for(let p=X.layout.modelParent(owner);p && p!==X.ROOT2;p=X.layout.modelParent(p)) ancestors.add(p);
    for(const el of $('violins').querySelectorAll('.hit[data-col]')) {
      const col=cols[Number(el.dataset.col)], id=col?.root ? X.layout.rootKey() : col?.id;
      const mark=el.querySelector('.transfer-direction');
      const direction=owners.has(id) ? (returns ? '←' : '→') : ancestors.has(id) ? '↳' : '';
      if (mark && mark.textContent!==direction) mark.textContent=direction;
    }
  }
  function removalTable(preview) {
    if(!preview.transfers.length)return '';
    const body=preview.transfers.map(m=>{
      const names=[m.label];
      for(let p=X.layout.modelParent(m.owner);p && p!==X.layout.rootKey() && p!==X.ROOT2;p=X.layout.modelParent(p))
        names.unshift(X.layout.label(p));
      const path=names.map(esc).join(' <span aria-hidden="true">›</span> ');
      const values=preview.display(X.S.mode,X.S.stat,m.owner);
      return '<div class="transfer-row"><span title="'+esc(preview.phase+' → '+m.label)+'">→ '+path+'</span>'+cells(values)+'</div>';
    }).join('');
    return '<div class="transfer-row"><span>Removing returns time to</span>'+sideHeads()+'</div>'+body;
  }
  function pick(id) {
    if (X.layout.isRest(id)) return;
    if (X.picked.has(id)) X.picked.delete(id);
    else X.picked.add(id);
    syncBar();
    X.violins.invalidate();
    X.render();
  }
  function siblingStep(direction) {
    const ids = X.layout.selectionRoots(X.picked), parent = X.layout.modelParent(ids[0]);
    if (ids.length < 2 || !ids.every(id => X.layout.modelParent(id) === parent)) return null;
    const order = X.layout.displayOrder(parent).filter(id => X.layout.shown(id));
    const at = direction === 'earlier' ? order.indexOf(ids[0])-1 : order.indexOf(ids.at(-1))+1;
    if (at < 0 || at >= order.length) return null;
    return {parent,before:order[direction === 'earlier' ? at : at+1] ?? null};
  }
  function syncBar() {
    const ids = [...X.picked];
    if (!ids.length) {
      bar.hidden = true;
      return;
    }
    const steps = ids.length < 2 ? '' : ['earlier','later'].map(action => {
      const label = 'Move selected phases ' + action;
      return `<button class="quiet-btn step-${action}" data-do="${action}" aria-label="${label}" title="${label}"${siblingStep(action) ? '' : ' disabled'}>${X.icon('chevron-right',14)}</button>`;
    }).join('');
    bar.innerHTML = `<span title="Drag a selected phase to move the selection">${ids.length} selected</span>${steps}<input data-name aria-label="Group name" value="${esc(X.layout.suggestName(ids))}"><button class="text-btn small" data-do="merge">Group</button><button class="text-btn small" data-do="remove">Delete</button><button class="quiet-btn" data-do="cancel" aria-label="Clear selection">×</button>`;
    bar.hidden = false;
  }
  function removePicked() {
    const ids = [...X.picked];
    safely(() => X.layout.remove(ids));
    clearPicked();
  }
  function clearPicked() {
    if (!X.picked.size) return false;
    X.picked.clear();
    syncBar();
    X.violins.invalidate();
    X.render();
    return true;
  }
  function showHide(at, force = false) {
    if (!at) {
      if (force || !controls.matches(':hover')) controls.hidden = true;
      return;
    }
    hideBtn.dataset.id = at.id;
    hideBtn.title = X.layout.lifts(at.id) ? 'Dissolve group; keep its base members' : 'Delete this subtree';
    hideBtn.setAttribute('aria-label', `Delete ${at.label}`);
    hideBtn.hidden = X.layout.isRest(at.id);
    controls.hidden = false;
    controls.style.transform = `translate(${Math.round(at.x - controls.offsetWidth / 2)}px,${Math.round(at.y - controls.offsetHeight)}px)`;
  }
  function showLift(name, px, py, onto, say) {
    if (name === null) {
      ghost.hidden = true;
      return;
    }
    ghost.innerHTML = `<b>${esc(name)}</b><span>${esc(say || 'Choose a destination')}</span>`;
    ghost.classList.toggle('off', onto === null && !say);
    ghost.style.transform = `translate(${Math.round(px + 14)}px,${Math.round(py + 12)}px)`;
    ghost.hidden = false;
  }
  function rename(id) {
    const at = X.violins.nameAt(id);
    if (!at) return;
    const input = document.createElement('input');
    input.className = 'name-edit';
    input.value = X.layout.label(id);
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', `New name for ${X.layout.label(id)}`);
    input.style.fontSize = `${at.size * at.z}px`;
    input.style.width = `${Math.round(Math.max(at.len + 48, 180) * at.z)}px`;
    input.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) rotate(${at.deg}deg) translate(-100%, -5px)`;
    let keep = true;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        keep = false;
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      input.remove();
      if (keep && input.value.trim() !== X.layout.label(id)) X.layout.rename(id, input.value);
    });
    $('violins').appendChild(input);
    input.focus({ preventScroll: true });
    input.select();
  }

  X.edit = {init, removalTable, highlight, pick, clearPicked, removePicked, showHide, showLift, rename};
})();
