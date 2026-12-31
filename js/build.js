(function (global) {
  "use strict";

  // Private work orders belong to this device/view, never shared recents.
  const machines = new Map();
  const examples = [
    ["Focus timer", "Dashboard card", "Make a 25-minute focus timer with Start, Pause and Reset. Keep it local, with no backend or network access."],
    ["Disk space", "Dashboard card", "Show free space on each disk. Highlight disks with less than 10% remaining. Use the host metrics API."],
    ["Daily notes", "Page and card", "Make a daily journal with search and a dashboard card showing today’s note. Keep entries on this machine."],
  ];
  const phases = { queued: "Queued", agent: "Agent working", validate: "Validating", install: "Installing", backend: "Starting backend" };
  const presets = { opencode: "OpenCode", codex: "Codex", claude: "Claude Code", gemini: "Gemini CLI", custom: "Custom agent" };
  let shell, state, $, esc, view, viewer, checkpoints, lastRecoveryOwner;

  function save(model) {
    if (!model.checkpoint || model.retired) return Promise.resolve();
    return model.checkpoint.save({
      target: model.target, selected: model.selected || null,
      drafts: [...model.drafts], retained: model.retained || [],
    }, { dirty: [...model.drafts.values()].some(d => d.text || d.pending?.length) || !!model.retained?.length })
      .then(() => { model.recoveryError = ""; })
      .catch(error => { model.recoveryError = error.message; })
      .finally(() => { if (current(view) && view.model === model) recoveryStatus(view); });
  }
  function recoveryStatus(v) {
    const model = v.model;
    $("buildRecovery").textContent = model.recoveryError
      ? `Draft recovery: ${model.recoveryError} Keep this view open.`
      : model.loading ? "Checking saved drafts…" : model.checkpoint ? "Device-local draft recovery enabled." :
        "Recovery is unavailable on this host. Keep this view open or copy the draft.";
    $("buildUncertain").hidden = ![...model.drafts.values()].some(d => d.pending?.length);
    const copies = [...(model.retained || []), ...[...model.drafts].filter(([, d]) => d.pending?.length)];
    $("buildRetained").hidden = !copies.length;
    $("buildRetainedText").value = copies.length ? JSON.stringify(copies, null, 2) : "";
  }
  async function restoreDrafts(v) {
    const model = v.model;
    if (!model.loading) return;
    try {
      checkpoints ??= import("./checkpoints.js").then(({ createCheckpoints }) => createCheckpoints({
        namespace: "build",
        async verify(key) {
          const [, node, machine] = JSON.parse(key);
          if (!machine) throw new Error("Build machine identity is unavailable.");
          const rows = await global.OrqellaApi.request(`/api/v1/nodes/${encodeURIComponent(node)}/modules?expected_machine=${encodeURIComponent(machine)}`);
          if (!Array.isArray(rows)) throw new Error("Build machine could not be verified.");
          const model = machines.get(key);
          if (model) model.verifiedModules = rows;
          const { owner } = await global.OrqellaApi.request("/api/v1/views/recovery");
          if (/^[a-f0-9]{64}$/.test(owner)) lastRecoveryOwner = owner;
          return { owner, binding: JSON.stringify(["build", owner, machine]), machine };
        },
      }));
      const manager = await checkpoints;
      model.checkpoint = await manager.open(model.key, { schema: "build.workspace", version: 1,
        restore(saved, { explicit }) {
          if (model.retired || (explicit && model.busy)) return false;
          if (!saved) return true;
          if (!Array.isArray(saved.drafts) || !Array.isArray(saved.retained) ||
              !(saved.target === null || typeof saved.target === "string") ||
              !(saved.selected === null || typeof saved.selected === "string")) return false;
          const validDraft = row => Array.isArray(row) && row.length === 2 && typeof row[0] === "string" &&
            row[1] && typeof row[1].text === "string" && typeof row[1].layout === "string" &&
            typeof row[1].review === "boolean" && Array.isArray(row[1].pending) && row[1].pending.every(p =>
              p && typeof p.text === "string" && typeof p.layout === "string" && typeof p.review === "boolean");
          if (![...saved.drafts, ...saved.retained].every(validDraft) ||
              new Set(saved.drafts.map(([key]) => key)).size !== saved.drafts.length) return false;
          const drafts = explicit ? new Map(model.drafts) : new Map();
          const retained = [...(explicit ? model.retained : []), ...saved.retained];
          for (const row of saved.drafts) {
            let identity;
            try { identity = JSON.parse(row[0]); } catch { return false; }
            if (!Array.isArray(identity) || identity.length !== 3) return false;
            const [repair, target, installation] = identity;
            const module = target && model.verifiedModules?.find(m => m.id === target);
            // Repair requires a fresh workshop snapshot. Keep its text selectable
            // rather than rebuilding a job object or automatically issuing a fix.
            if (repair || (target && (!module || installation !== (module.recovery_id || module.instance_id)))) retained.push(row);
            else {
              const existing = drafts.get(row[0]);
              if (existing && (existing.text || existing.pending?.length) &&
                  JSON.stringify(existing) !== JSON.stringify(row[1])) retained.push([row[0], existing]);
              drafts.set(row[0], row[1]);
            }
          }
          model.drafts = drafts;
          model.retained = retained;
          if ((explicit || !model.requestedTarget) && [...drafts.keys()].some(key => JSON.parse(key)[1] === saved.target)) {
            model.target = saved.target;
            if (explicit) { model.repair = null; model.requestedTarget = null; }
          }
          model.selected = saved.selected;
          return true;
        },
      });
    } catch (error) { model.recoveryError = error.message; }
    finally {
      model.loading = false;
      if (current(view) && view.model === model) {
        compose(view);
        if (view.jobsLoaded) renderJobs(view);
      }
    }
  }

  async function listSaved(v) {
    if (v.model.loading || v.model.busy || !v.model.checkpoint) return;
    const list = $("buildSavedList");
    try {
      const copies = await v.model.checkpoint.saved();
      if (!current(v)) return;
      v.savedCopies = copies;
      list.replaceChildren();
      for (const [index, copy] of copies.entries()) {
        const button = document.createElement("button");
        button.type = "button"; button.className = "button ghost small-button";
        button.dataset.saved = String(index);
        button.textContent = `Restore copy · ${new Date(copy.updated).toLocaleString()}`;
        list.append(button);
      }
      if (!copies.length) list.textContent = "No other saved work for this computer.";
      list.hidden = false;
    } catch (error) {
      v.model.recoveryError = error.message;
      if (current(v)) recoveryStatus(v);
    }
  }
  async function restoreSaved(v, index) {
    const copy = v.savedCopies?.[index];
    if (!copy || v.model.loading || v.model.busy || !v.model.checkpoint) return;
    v.model.loading = true;
    controls(v);
    try {
      await v.model.checkpoint.restore(copy.id);
      await save(v.model);
      if (current(v)) $("buildFeedback").textContent = "Saved work restored. Conflicting drafts are kept under Retained copies.";
    } catch (error) { v.model.recoveryError = error.message; }
    finally {
      v.model.loading = false;
      if (current(v)) {
        compose(v);
        if (v.jobsLoaded) renderJobs(v);
        $("buildSavedList").hidden = true;
      }
    }
  }

  async function clearSaved() {
    if (!state?.info?.platform?.features?.includes("modules.recovery.v1") && !lastRecoveryOwner) return;
    const { clearCheckpoints } = await import("./checkpoints.js");
    let owner = lastRecoveryOwner;
    try { owner = (await global.OrqellaApi.request("/api/v1/views/recovery")).owner; }
    catch (error) { if (!owner) throw error; }
    await clearCheckpoints(owner);
  }

  function hasDrafts() {
    for (const model of machines.values()) {
      for (const d of model.drafts.values()) if (d.text || d.pending?.length) return true;
      if (model.retained?.length) return true;
    }
    return false;
  }

  function guardDrafts(event) {
    if (!hasDrafts()) return;
    event.preventDefault();
    event.returnValue = true;
  }

  function endSession() {
    unmount();
    for (const model of machines.values()) model.retired = true;
    machines.clear();
    const old = checkpoints; checkpoints = undefined;
    if (old) void old.then(manager => manager.close()).catch(() => {});
    viewer = null;
    global.removeEventListener("beforeunload", guardDrafts);
    if ($("buildPrompt")) $("buildPrompt").value = "";
    if ($("buildRetainedText")) $("buildRetainedText").value = "";
    if ($("buildRetained")) $("buildRetained").hidden = true;
  }

  function install(ctx) {
    shell = ctx;
    ({ state, $, esc } = ctx);
    document.addEventListener("visibilitychange", () => {
      if (!current(view)) return;
      if (document.hidden) clearTimeout(state.buildPollTimer);
      else void poll(view, true);
    });
  }

  function model(node) {
    const machine = state.nodes?.find(n => n.id === node);
    const key = JSON.stringify([state.info?.config?.machine_id, node,
      node === "local" ? state.info?.config?.machine_id : machine?.machine_id]);
    if (!machines.has(key)) machines.set(key, {
      target: null, repair: null, drafts: new Map(), selected: null, busy: false,
      key, retained: [],
      loading: !!state.info?.platform?.features?.includes("modules.recovery.v1"),
    });
    return machines.get(key);
  }

  function current(v) {
    return v && v === view && v.node === state.node && state.view === "build" && !state.app && v.root.isConnected;
  }

  function unmount() {
    clearTimeout(state.buildPollTimer);
    if (view) {
      clearInterval(view.clock);
      view.controller.abort();
    }
    view = null;
  }

  function returning() {
    return viewer?.node === state.node && ((viewer.module && state.module === viewer.module && state.modulePath === viewer.path)
      || (viewer.mount && state.app?.mount === viewer.mount));
  }

  function updateReturnLink() {
    const button = document.querySelector('#utilityNav [data-view="build"]');
    if (!button) return;
    const back = returning();
    button.title = back ? "Back to build" : "Build";
    button.querySelector(".nav-label").textContent = button.title;
    button.querySelector(".nav-glyph").textContent = back ? "←" : "✦";
  }

  function edit(id) {
    if (!state.modules.some(m => m.id === id)) return;
    Object.assign(model(state.node), { target: id, repair: null, requestedTarget: id });
    shell.selectView("build");
    $("buildPrompt")?.focus();
  }

  function draft(v) {
    const { drafts, repair, target } = v.model;
    const module = target && state.modules.find(m => m.id === target);
    const installation = target && (module?.recovery_id || module?.instance_id);
    const key = JSON.stringify([repair?.id, target, installation]);
    if (!drafts.has(key)) drafts.set(key, { text: "", layout: "", review: true, pending: [] });
    return drafts.get(key);
  }

  function renderBuild() {
    unmount();
    const node = state.node;
    const root = $("corePage");
    root.innerHTML = `<div class="build-workspace">
      <div class="row spread wrap build-head"><h1>Build</h1><div class="row wrap"><b>${esc(shell.currentNode().name)}</b><span class="muted">/</span><span id="buildAgent"></span></div></div>
      <button class="button ghost build-jump" id="buildJump" type="button">Build sessions ↓</button>
      <div class="build-columns">
        <div class="build-main">
          <section class="card flat build-form">
            <div class="build-modes" role="group" aria-label="Build mode">
              <button id="buildNew">New module</button><button id="buildEdit">Edit existing</button>
            </div>
            <div id="buildSetup" hidden></div>
            <div id="buildPicker" hidden>
              <div class="row spread"><b id="buildTarget"></b><button id="buildChange" class="button ghost small-button">Change</button></div>
              <div id="buildChoices">
                <input class="field" type="search" id="buildFind" placeholder="Find an installed module…" aria-label="Find an installed module">
                <div id="buildModules"></div>
              </div>
            </div>
            <div id="buildRepair" class="small" hidden></div>
            <label class="build-question" id="buildQuestion" for="buildPrompt"></label>
            <textarea class="field" id="buildPrompt" rows="3"></textarea>
            <div class="row wrap" id="draftWarning" hidden>
              <span class="small muted">Private draft · kept in this view; recovery status appears below.</span>
              <button class="button ghost" id="copyDraft" type="button">Copy draft</button>
              <button class="button ghost" id="discardBuildDraft" type="button">Discard draft</button>
            </div>
            <p id="buildRecovery" class="small" role="status"></p>
            <p id="buildUncertain" class="small" role="status" hidden>Previous submission unconfirmed. Check Build sessions before starting again.</p>
            <details id="buildRetained" hidden><summary>Retained drafts and unconfirmed submissions</summary>
              <textarea id="buildRetainedText" class="field" rows="6" readonly aria-label="Retained Build drafts"></textarea>
              <button id="discardBuildCopies" class="button ghost" type="button">Discard retained copies</button>
            </details>
            <button id="findSavedBuildDrafts" class="button ghost small-button" type="button">Saved work from other windows</button>
            <div id="buildSavedList" class="row wrap" aria-live="polite" hidden></div>
            <div class="row wrap" id="buildExamples">${examples.map(([label], i) =>
              `<button class="button ghost small-button" data-example="${i}">${label}</button>`).join("")}</div>
            <div class="row wrap spread build-controls">
              <select class="field" id="buildLayout" aria-label="Requested layout">
                <option value="">Let agent decide</option><option>Dashboard card</option><option>Full page</option><option>Page and card</option>
              </select>
              <label class="small"><input type="checkbox" id="buildReview"> Review before install</label>
              <button class="button" id="startBuild" disabled>Start build</button>
            </div>
            <p class="small muted" id="buildPolicy"></p>
            <p class="small muted">Starting runs the agent as your OS user. It can change files and send data to its provider before installation review.</p>
            <label class="small muted" id="buildFollowLabel"><input type="checkbox" id="buildFollow"> Open conversation automatically</label>
            <p id="buildFeedback" class="small" role="status"></p>
          </section>
          <div id="buildResult" tabindex="-1" aria-label="Build details"></div>
        </div>
        <aside class="build-sessions" aria-label="Build sessions">
          <div class="row spread"><h2>Build sessions</h2><button id="refreshJobs" class="button ghost small-button" title="Refresh sessions and installed modules">Refresh</button></div>
          <input id="jobSearch" class="field" type="search" placeholder="Search modules and prompts" aria-label="Search build sessions">
          <p class="small muted" role="status" id="jobsNotice"></p>
          <div id="jobList"></div>
          <button id="clearFinished" class="button ghost small-button" hidden></button>
        </aside>
      </div>
    </div>`;
    const v = view = { node, root: root.firstElementChild, model: model(node), jobs: [], generation: 0,
      ready: false, options: null, pendingOpen: null, inventoryDirty: true, controller: new AbortController() };
    v.workshop = global.OrqellaApi.workshop(node);
    viewer = null;
    updateReturnLink();
    $("buildNew").onclick = () => choose(v, null);
    $("buildEdit").onclick = () => choose(v, "");
    $("buildChange").onclick = () => choose(v, "");
    $("buildFind").oninput = () => renderPicker(v);
    $("buildFind").onkeydown = e => {
      if (e.key === "Enter") $("buildModules").querySelector("button")?.click();
    };
    $("buildPrompt").oninput = () => { draft(v).text = $("buildPrompt").value; controls(v); void save(v.model); };
    $("discardBuildDraft").onclick = () => {
      Object.assign(v.composedDraft || draft(v), { text: "", layout: "", review: true, pending: [] });
      compose(v); void save(v.model);
    };
    $("discardBuildCopies").onclick = () => {
      v.model.retained = [];
      for (const d of v.model.drafts.values()) d.pending = [];
      controls(v); void save(v.model);
    };
    $("findSavedBuildDrafts").onclick = () => listSaved(v);
    $("buildSavedList").onclick = event => {
      const button = event.target.closest("[data-saved]");
      if (button) void restoreSaved(v, Number(button.dataset.saved));
    };
    $("copyDraft").onclick = async () => {
      const input = $("buildPrompt");
      try {
        await navigator.clipboard.writeText(input.value);
        if (current(v)) $("buildFeedback").textContent = "Draft copied to your clipboard.";
      } catch {
        if (current(v)) {
          input.select();
          $("buildFeedback").textContent = "Draft selected. Use your device’s Copy command.";
        }
      }
    };
    $("buildPrompt").onkeydown = e => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
        e.preventDefault();
        $("startBuild").click();
      }
    };
    $("buildExamples").onclick = e => {
      const button = e.target.closest("[data-example]");
      if (!button || v.model.loading) return;
      const d = draft(v);
      if (d.text.trim() && !examples.some(ex => ex[2] === d.text) && !confirm("Replace this draft with the example?")) return;
      [, d.layout, d.text] = examples[Number(button.dataset.example)];
      compose(v);
      void save(v.model);
      $("buildPrompt").focus();
    };
    $("buildLayout").onchange = () => { draft(v).layout = $("buildLayout").value; void save(v.model); };
    $("buildReview").onchange = () => { draft(v).review = $("buildReview").checked; controls(v); void save(v.model); };
    try { $("buildFollow").checked = global.OrqellaStore.storage().getItem("orqella.build.follow") === "1"; } catch {}
    $("buildFollow").onchange = () => {
      if (!$("buildFollow").checked) {
        v.pendingOpen = null;
        v.automaticViewer?.abort();
      }
      try { global.OrqellaStore.storage().setItem("orqella.build.follow", $("buildFollow").checked ? "1" : "0"); } catch {}
    };
    $("startBuild").onclick = () => start(v);
    $("jobSearch").oninput = () => sessions(v);
    $("jobList").onclick = e => {
      const row = e.target.closest("[data-job]");
      if (!row) return;
      selectJob(v, row.dataset.job);
      global.OrqellaSearch.record("build", row.dataset.job, node);
      $("buildResult").focus({ preventScroll: true });
      $("buildResult").scrollIntoView({ block: "nearest" });
    };
    $("buildJump").onclick = () => {
      $("jobSearch").focus({ preventScroll: true });
      $("jobSearch").scrollIntoView({ block: "start" });
    };
    $("refreshJobs").onclick = () => { void options(v); void poll(v, true); };
    $("clearFinished").onclick = () => remove(v);
    compose(v);
    if (v.model.loading && !v.model.recovering) v.model.recovering = restoreDrafts(v);
    void options(v);
    v.first = poll(v);
    v.clock = setInterval(() => { if (current(v) && !document.hidden) times(v); }, 1000);
  }

  function choose(v, target, repair = null, text = "") {
    if (v.model.loading) return;
    Object.assign(v.model, { target, repair });
    const d = draft(v);
    if (text && (!d.text || d.text === text || confirm("Replace the saved draft with this request?"))) {
      d.text = text;
      d.layout = "";
    }
    if (repair?.progress?.review) d.review = true;
    $("buildFeedback").textContent = "";
    $("buildFind").value = "";
    compose(v);
    void save(v.model);
    $(target === "" ? "buildFind" : "buildPrompt").focus();
  }

  function renderPicker(v) {
    const id = v.model.target;
    $("buildPicker").hidden = id === null;
    if (id === null) return;
    const module = state.modules.find(m => m.id === id);
    $("buildTarget").textContent = module ? `${module.name} · ${module.version}${module.enabled ? "" : " · disabled"}` : id ? `${id} · unavailable` : "";
    $("buildChange").hidden = !id;
    $("buildChoices").hidden = Boolean(id);
    if (id) return;
    const q = $("buildFind").value.toLowerCase().trim();
    const modules = state.modules.filter(m => `${m.name} ${m.id}`.toLowerCase().includes(q)).sort((a,b) => a.name.localeCompare(b.name));
    const list = $("buildModules");
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.editModule;
    list.innerHTML = modules.map(m => {
      const icon = shell.moduleIconUrl(m);
      return `<button data-edit-module="${esc(m.id)}">${icon ? `<img alt="" src="${esc(icon)}">` : "◇"}<b>${esc(m.name)}</b><small>${esc(m.version)}${m.enabled ? "" : " · disabled"}</small></button>`;
    }).join("") || `<p class="small muted">${esc(state.modulesError || (q ? "No matching modules." : "No installed modules."))}</p>`;
    if (focused) [...list.children].find(el => el.dataset.editModule === focused)?.focus({ preventScroll: true });
    list.onclick = e => {
      const button = e.target.closest("[data-edit-module]");
      if (button) choose(v, button.dataset.editModule);
    };
  }

  function compose(v) {
    const { target, repair } = v.model;
    const d = draft(v);
    v.composedDraft = d;
    const editing = target !== null;
    $("buildNew").setAttribute("aria-pressed", String(!editing));
    $("buildEdit").setAttribute("aria-pressed", String(editing));
    renderPicker(v);
    $("buildRepair").hidden = !repair;
    $("buildRepair").textContent = repair ? `Using a copy of workshop ${repair.id.slice(0,8)}. Select a mode above to start fresh.` : "";
    $("buildQuestion").textContent = repair ? "What should the agent fix?" : editing ? "What should change?" : "What would you like to build?";
    $("buildPrompt").disabled = target === "" || v.model.loading;
    $("buildPrompt").placeholder = target === "" ? "Select a module above to start an edit." :
      editing || repair ? "Describe the change and what to keep." : "Describe what it should show, how it should work, and anything to avoid.";
    $("buildPrompt").value = d.text;
    $("buildLayout").value = d.layout;
    $("buildExamples").hidden = $("buildLayout").hidden = editing || Boolean(repair);
    controls(v);
    recoveryStatus(v);
  }

  async function options(v) {
    const request = v.optionsRequest = {};
    let info, problem;
    try {
      info = await (await v.workshop).options(v.controller.signal);
    } catch (error) { problem = error.message; }
    if (!current(v) || request !== v.optionsRequest) return;
    v.options = info;
    v.problem = problem;
    v.ready = !problem;
    controls(v);
    sessions(v);
    result(v);
  }

  function controls(v) {
    const { target, busy, repair } = v.model;
    const d = draft(v);
    const changed = v.composedDraft && v.composedDraft !== d;
    const local = v.node === "local";
    const legacy = local && state.info?.config?.agent;
    const agent = v.options?.agent || legacy?.preset;
    const missing = v.options ? !v.options.configured : legacy?.command === "";
    const unavailable = !missing && (v.options ? !v.options.available : local && state.info?.agent_available === false);
    $("buildAgent").textContent = missing ? "No build agent" : `${presets[agent] || agent || (local ? "Build agent" : "Machine default")}${unavailable ? " · not found" : ""}`;
    const setup = $("buildSetup");
    setup.hidden = !missing && !unavailable;
    if (!setup.hidden && !setup.childElementCount) setup.innerHTML = `<p>${local ? "Choose an available coding agent to build modules." : `Configure a build agent in Settings → Agents on ${esc(shell.currentNode().name)}.`}</p>
      <div class="row wrap">${local ? '<button class="button" data-setup-agent>Choose agent</button>' : ""}<button class="button ghost" data-browse-apps>Browse apps</button></div>`;
    if (hasDrafts()) global.addEventListener("beforeunload", guardDrafts);
    else global.removeEventListener("beforeunload", guardDrafts);
    $("draftWarning").hidden = !d.text;
    recoveryStatus(v);
    $("buildPrompt").disabled = v.model.loading || target === "" || changed;
    if (changed) $("buildRecovery").textContent = "This installation changed. Copy the retained draft or choose a target again.";
    $("buildReview").checked = d.review;
    $("buildReview").disabled = v.model.loading || target === "" || !!repair?.progress?.review || !v.ready;
    $("buildLayout").disabled = v.model.loading;
    for (const id of ["buildNew", "buildEdit", "buildChange", "discardBuildDraft", "discardBuildCopies"]) {
      $(id).disabled = v.model.loading;
    }
    $("findSavedBuildDrafts").disabled = v.model.loading || busy || !v.model.checkpoint;
    $("buildFollowLabel").hidden = v.options?.viewer === false;
    const policy = d.review ? "Review the proposed files before installing." : target === null
      ? "Valid modules install automatically." : "Valid edits replace installed code only if the original is unchanged.";
    $("buildPolicy").textContent = v.problem ? `Could not check Build support: ${v.problem} Refresh sessions to retry.`
      : `${policy} Sensitive permissions require approval.${v.ready && !v.options ? " Update the hub and target for source review, or uncheck review to allow automatic installation." : ""}`;
    const button = $("startBuild");
    button.textContent = busy ? "Starting…" : repair ? "Start fix" : target === null ? "Start build" : "Start edit";
    button.disabled = changed || v.model.loading || !v.ready || busy || missing || unavailable || !d.text.trim() || (!v.options && (d.review || repair))
      || (target !== null && !state.modules.some(m => m.id === target));
  }

  async function start(v) {
    const d = draft(v);
    const { target, repair } = v.model;
    const prompt = d.text.trim() + (d.layout ? `\n\nRequested layout: ${d.layout}.` : "");
    if (v.composedDraft !== d || v.model.loading || v.model.busy || !v.ready || (!v.options && (d.review || repair))) return;
    const request = { prompt, moduleId: target, review: d.review, repair, automaticOnly: !v.options };
    const original = { ...d };
    const pending = { text: d.text, layout: d.layout, review: d.review };
    d.pending.push(pending);
    v.model.busy = true;
    controls(v);
    $("buildFeedback").textContent = "Preparing workshop…";
    try {
      await save(v.model);
      if (v.model.retired) return;
      const job = await (await v.workshop).start(request);
      d.pending = d.pending.filter(item => item !== pending);
      if (d.text === original.text && d.layout === original.layout && d.review === original.review) {
        Object.assign(d, { text: "", layout: "", review: true });
      }
      v.viewer?.abort();
      v.model.selected = job.id;
      global.OrqellaSearch.record("build", job.id, v.node);
      if (!current(v)) {
        if (current(view) && view.model === v.model) {
          if (draft(view) === d) compose(view);
          void poll(view, true);
        }
        return;
      }
      if (draft(v) === d && !d.text) {
        v.model.repair = null;
        compose(v);
      }
      $("buildFeedback").textContent = "";
      $("jobSearch").value = "";
      v.pendingOpen = $("buildFollow").checked && v.options?.viewer !== false ? job.id : null;
      v.jobs = [job, ...v.jobs.filter(j => j.id !== job.id)];
      renderJobs(v);
      $("buildResult").scrollIntoView({ block: "nearest" });
      v.inventoryDirty ||= installed(job);
      void poll(v);
    } catch (error) {
      if (current(v)) {
        $("buildFeedback").textContent = `Could not confirm start: ${error.message} Check Build sessions on ${shell.currentNode().name} before trying again.`;
        void poll(v);
      }
    } finally {
      v.model.busy = false;
      void save(v.model);
      if (current(view) && view.model === v.model) controls(view);
    }
  }

  const active = j => ["queued", "running"].includes(j.status);
  const finished = j => ["succeeded", "failed"].includes(j.status);
  const installed = j => j.installed || j.status === "succeeded";
  const moduleFor = j => state.modules.find(m => m.id === j.module_id);
  const title = j => (j.kind === "edit" ? "Edit " : "") + (j.progress?.name || moduleFor(j)?.name || j.module_id
    || j.prompt?.trim().split("\n")[0].slice(0, 72) || "New module");

  function issue(j) {
    if (j.progress?.issue) return j.progress.issue;
    if (/already exists; choose a new ID/.test(j.error)) return "id_taken";
    if (/changed or was removed|no base digest/.test(j.error)) return "source_changed";
    return "";
  }

  function status(j) {
    if (active(j)) return phases[j.progress?.phase] || (j.status === "queued" ? "Queued" : "Running");
    if (j.status === "review") return "Ready for review";
    if (j.status === "interrupted") return "Interrupted";
    if (j.installed && j.status === "failed") return "Backend needs attention";
    if (!installed(j)) return ({ source_changed: "Source changed", id_taken: "ID already used",
      review_changed: "Review expired", validate: "Validation failed", agent: "Agent failed", install: "Install failed" })[issue(j)] || "Failed";
    if (moduleFor(j)?.pending_permissions?.length) return "Review permissions";
    return j.recovered ? "Recovered" : j.kind === "edit" ? "Updated" : "Installed";
  }

  function group(j) {
    return active(j) ? 0 : j.status !== "succeeded" || moduleFor(j)?.pending_permissions?.length ? 1 : 2;
  }

  function duration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s/60)}m ${s%60}s` : `${Math.floor(s/3600)}h ${Math.floor(s/60)%60}m`;
  }

  function times(v) {
    const job = v.jobs.find(j => j.id === v.model.selected);
    if (!job || !$("buildTime")) return;
    const start = Date.parse(job.started_at);
    const end = Date.parse(job.finished_at) || Date.now();
    $("buildTime").textContent = Number.isFinite(start) ? `${new Date(start).toLocaleString()} · ${duration(end-start)}` : "";
  }

  function sessions(v) {
    const query = $("jobSearch").value.trim().toLowerCase();
    const groups = [[], [], []];
    for (const job of v.jobs) {
      if (!query || [title(job), job.module_id, job.prompt, job.id, status(job)].join(" ").toLowerCase().includes(query)) {
        groups[group(job)].push(job);
      }
    }
    const labels = ["In progress", "Needs attention", "Completed"];
    const markup = groups.map((jobs, i) => !jobs.length ? "" :
      `<h3 class="eyebrow">${labels[i]} · ${jobs.length}</h3>` + jobs.map(j => {
        const time = Date.parse(j.started_at);
        const when = Number.isFinite(time) ? new Date(time).toLocaleDateString(undefined, { month:"short", day:"numeric" }) : "";
        return `<button class="job" data-job="${esc(j.id)}" aria-current="${v.model.selected === j.id}" data-group="${i}">
          <span aria-hidden="true">${["◉", "△", "✓"][i]}</span><span><b>${esc(title(j))}</b><small>${esc(status(j))}</small></span><time>${esc(when)}</time></button>`;
      }).join("")).join("") || `<p class="small muted">${query ? "No matching sessions." : "No build sessions yet."}</p>`;
    const list = $("jobList");
    if (v.markup !== markup) {
      const focused = list.contains(document.activeElement) && document.activeElement.dataset.job;
      list.innerHTML = markup;
      v.markup = markup;
      if (focused) row(focused)?.focus({ preventScroll: true });
    }
    const count = v.jobs.filter(finished).length;
    $("clearFinished").hidden = !count || v.options?.clear_finished !== true;
    $("clearFinished").textContent = `Clear finished (${count})`;
    const attention = v.jobs.filter(j => group(j) === 1).length;
    $("buildJump").textContent = `${v.jobs.filter(active).length} running · ${attention} ${attention === 1 ? "needs" : "need"} attention · Sessions ↓`;
  }

  function row(id) {
    return [...$("jobList").querySelectorAll("[data-job]")].find(el => el.dataset.job === id);
  }

  function selectJob(v, id) {
    if (v.model.selected !== id) v.viewer?.abort();
    v.model.selected = id;
    void save(v.model);
    if (id !== v.pendingOpen) v.pendingOpen = null;
    renderJobs(v);
  }

  async function focusJob(id) {
    const v = view;
    if (!current(v)) return false;
    await v.first;
    if (!current(v) || !v.jobs.some(j => j.id === id)) return false;
    $("jobSearch").value = "";
    selectJob(v, id);
    row(id)?.focus({ preventScroll: true });
    row(id)?.scrollIntoView({ block: "center" });
    return true;
  }

  function renderJobs(v) {
    if (!v.jobs.some(j => j.id === v.model.selected)) {
      v.viewer?.abort();
      v.model.selected = (v.jobs.find(active) || v.jobs[0])?.id;
    }
    sessions(v);
    result(v);
    times(v);
  }

  async function poll(v, force = false) {
    if (!current(v)) return;
    const generation = ++v.generation;
    const valid = () => current(v) && generation === v.generation;
    clearTimeout(state.buildPollTimer);
    $("refreshJobs").disabled = true;
    let retry = false;
    try {
      const jobs = await (await v.workshop).list(v.controller.signal);
      if (!valid()) return;
      if (force || jobs.some(j => installed(j) && !v.jobs.some(old => old.id === j.id && installed(old)))) v.inventoryDirty = true;
      v.jobs = state.jobs = jobs;
      v.jobsLoaded = true;
      state.jobsUpdatedAt = new Date();
      $("jobsNotice").textContent = "";
      if (v.inventoryDirty && shell.reloadModules) {
        try {
          await shell.reloadModules(v.node, valid);
          if (!valid()) return;
          v.inventoryDirty = false;
          renderPicker(v);
          controls(v);
        } catch (error) {
          if (!valid()) return;
          $("jobsNotice").textContent = `Refresh modules: ${error.message}`;
          retry = true;
        }
      }
      renderJobs(v);
      if (v.pendingOpen) {
        const j = jobs.find(job => job.id === v.pendingOpen);
        if (j?.session_id) {
          v.pendingOpen = null;
          void conversation(v, j, true);
        } else if (j && !active(j)) v.pendingOpen = null;
      }
    } catch (error) {
      if (!valid()) return;
      $("jobsNotice").textContent = `Could not refresh sessions. ${error.message}`;
      retry = true;
    } finally {
      if (valid()) {
        $("refreshJobs").disabled = false;
        if (!document.hidden && (retry || v.jobs.some(active))) {
          state.buildPollTimer = setTimeout(() => poll(v), retry ? 10000 : 3000);
        }
      }
    }
  }

  // Result actions are scoped to the selected job and machine, not list positions.
  async function conversation(v, j, automatic = false) {
    v.viewer?.abort();
    v.viewer = new AbortController();
    v.automaticViewer = automatic ? v.viewer : null;
    const signal = AbortSignal.any([v.viewer.signal, v.controller.signal]);
    try {
      const open = await (await v.workshop).conversation(j, signal);
      if (signal.aborted || !current(v) || v.model.selected !== j.id) return;
      viewer = { node: v.node, module: open.module, path: open.path || "", mount: open.app?.mount };
      if (!await shell.openConversationPayload(open, signal)) throw new Error("Could not open the configured viewer.");
      updateReturnLink();
      global.OrqellaSearch.record("build", j.id, v.node);
    } catch (error) {
      if (signal.aborted || !current(v) || v.model.selected !== j.id) return;
      viewer = null;
      shell.toast("Could not open conversation", error.message, "bad");
    }
  }

  async function remove(v, j) {
    const jobs = v.jobs;
    const label = j ? `“${title(j)}”` : `${jobs.filter(finished).length} completed or failed sessions`;
    const caution = j?.status === "interrupted" ? " Check that the external agent has stopped before discarding its work." :
      j ? "" : " Running, interrupted and review sessions are kept.";
    if (!confirm(`Remove ${label} on ${shell.currentNode().name}? This deletes workshop copies, not installed modules.${caution}`)) return;
    try {
      const workshop = await v.workshop;
      if (j) await workshop.discard(j);
      else await workshop.clearFinished(jobs);
      if (!current(v)) return;
      if (v.model.repair && (j ? j.id === v.model.repair.id : jobs.some(job => job.id === v.model.repair.id && finished(job)))) choose(v, null);
      await poll(v);
    } catch (error) { shell.toast("Could not remove sessions", error.message, "bad"); }
  }

  function summary(changes) {
    return `${changes.added} added · ${changes.modified} modified · ${changes.deleted} deleted`;
  }

  function timeline(j) {
    if (!j.progress?.phase) return "";
    const steps = [["queued", j.kind === "edit" ? "Copy source" : "Prepare"], ["agent","Build"], ["validate","Validate"]];
    if (j.progress.review) steps.push(["review","Review"]);
    steps.push(["install","Install"]);
    if (j.progress.phase === "backend") steps.push(["backend","Start backend"]);
    const position = installed(j) && j.progress.phase !== "backend" ? steps.length
      : Math.max(0, steps.findIndex(([key]) => key === j.progress.phase));
    return `<ol class="build-steps">${steps.map(([,label], i) =>
      `<li class="${i < position ? "done" : i === position ? "now" : ""}">${i < position ? "✓ " : i === position ? "● " : ""}${label}</li>`).join("")}</ol>`;
  }

  function description(j, m) {
    if (active(j)) return "You can leave Build. The job runs on the selected machine.";
    if (j.status === "review") return "Validated. Review the files and requested permissions before installing.";
    if (j.status === "interrupted") return "Orqella restarted. The agent may still be working. Check the conversation and files before recovering.";
    if (installed(j)) {
      if (!m) return "This module is no longer in the current inventory. Refresh to check again.";
      if (j.status === "failed") return "Installed, but backend startup was not confirmed. Check its log and module settings.";
      if (!m.enabled) return "Installed but disabled. Enable the module in Settings.";
      if (m.pending_permissions?.length) return `Installed. Review access to ${m.pending_permissions.join(", ")}.`;
      return [m.has_page && "Page", m.has_overview && "Dashboard card", m.has_settings && "Settings",
        m.permissions?.length ? "No pending permissions" : "No host permissions requested"].filter(Boolean).join(" · ");
    }
    if (issue(j) === "source_changed") return "The installed source changed or was removed. The workshop is intact. Compare both copies before starting a new edit.";
    if (issue(j) === "id_taken") return "Another module uses this ID. Ask the agent for an unused ID or edit the installed module instead.";
    if (issue(j) === "review_changed") return "Files changed after review. Validate again before installing.";
    return "Nothing was installed. Inspect the failure, then fix the workshop or start again.";
  }

  function result(v) {
    const j = v.jobs.find(job => job.id === v.model.selected);
    const panel = $("buildResult");
    if (!j) {
      panel.replaceChildren();
      v.signature = null;
      return;
    }
    const m = moduleFor(j);
    const signature = JSON.stringify([j, m?.name, m?.enabled, m?.version, m?.pending_permissions, m?.has_page,
      m?.has_overview, v.ready, v.options?.protocol, v.options?.viewer, state.dashboards?.map(d => [d.id,d.name])]);
    if (signature === v.signature) return;
    v.signature = signature;
    const open = panel.dataset.id === j.id && panel.querySelector("#jobDetails")?.open;
    panel.dataset.id = j.id;
    const image = m && shell.moduleIconUrl(m);
    const label = active(j) ? "In progress" : j === v.jobs[0] ? "Latest result" : "Selected build";
    panel.innerHTML = `<div class="row wrap spread build-result-head"><h2>${label}</h2><small class="muted" id="buildTime"></small></div>
      <article class="card flat build-outcome">
        <div class="row wrap spread"><div class="row build-name"><span class="build-mark">${image ? `<img src="${esc(image)}" alt="">` : "✦"}</span>
          <div><h2>${esc(title(j))}</h2><small class="muted">${esc([shell.currentNode().name, presets[j.progress?.agent] || j.progress?.agent, j.module_id].filter(Boolean).join(" · "))}</small></div></div>
          <span role="status" class="chip ${group(j) === 2 ? "ok" : "warn"}">${esc(status(j))}</span></div>
        ${timeline(j)}
        <p>${esc(description(j,m))}</p>
        ${j.error && j.status !== "interrupted" ? `<p class="build-error small">${esc(j.error)}</p>` : ""}
        ${j.progress?.changes ? `<p class="small muted">${esc(summary(j.progress.changes))}</p>` : ""}
        <div class="row wrap" id="buildActions"></div>
        <section id="buildExtra" hidden></section>
        <details id="jobDetails" ${open ? "open" : ""}><summary>Request and workshop</summary>
          <p class="build-request">${esc(j.prompt)}</p><small class="muted">Job ${esc(j.id)}</small>
          ${j.workspace ? `<p class="small">Workshop: <code>${esc(j.workspace)}</code></p>` : ""}
          ${j.installed_path ? `<p class="small">Installed: <code>${esc(j.installed_path)}</code></p>` : ""}
          ${!installed(j) && !active(j) ? "<p class='small muted'>Keep a copy before removing this session. Compare source without .git or runtime data/. To save as a new module, use an unused ID and validate the copy with orqella module check.</p>" : ""}
          <div class="row wrap" id="buildSecondary"></div>
        </details>
      </article>`;
    const actions = $("buildActions"), details = $("buildSecondary");
    function add(text, fn, container = actions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = container === actions && !container.childElementCount ? "button" : "button ghost small-button";
      button.textContent = text;
      button.onclick = async () => {
        if (!button.isConnected || !current(v)) return;
        button.disabled = true;
        try { await fn(); }
        catch (error) { shell.toast(text, error.message, "bad"); }
        finally { button.disabled = false; }
      };
      container.append(button);
      return button;
    }
    const hasViewer = j.session_id && v.options?.viewer !== false;
    const talk = () => add("Open conversation", () => conversation(v,j));
    const settings = () => {
      state.settingsModule = m.id;
      shell.selectView("settings", "modules");
    };
    if (active(j)) {
      if (hasViewer) talk();
      else actions.textContent = v.options?.viewer === false ? "No conversation viewer configured." : "Waiting for a conversation ID…";
    } else if (installed(j)) {
      if (m) {
        if (j.status === "failed") {
          const button = add("Show backend log", async () => {
            if ($("buildExtra").hidden) {
              await log(v, m);
              button.textContent = "Hide backend log";
            } else {
              $("buildExtra").hidden = true;
              button.textContent = "Show backend log";
            }
          });
        }
        if (m.pending_permissions?.length) add("Review permissions", () => shell.openPermissions(m.id, v.node));
        if (m.enabled && m.has_page) add("Open module", () => shell.selectModule(m.id));
        if (m.enabled && m.has_overview) {
          const dashboards = state.dashboards || [];
          if (!dashboards.length) add("Create dashboard", () => shell.selectView("settings","dashboards"));
          else {
            const key = shell.moduleKey(m);
            const visible = d => d.visible?.[key] ?? (d.defaultVisible && m.overview_default !== false);
            const primary = dashboards.find(d => d.id === state.dashboardId) || dashboards[0];
            const picker = document.createElement("select");
            picker.className = "field build-destination";
            picker.setAttribute("aria-label", "Destination dashboard");
            for (const d of dashboards) picker.add(new Option(shell.dashboardLabel(d), d.id));
            picker.value = primary.id;
            if (dashboards.length > 1) actions.append(picker);
            const destination = () => state.dashboards.find(d => d.id === picker.value);
            const place = add("", () => {
              const d = destination();
              if (!d) throw new Error("Dashboard removed. Refresh to choose another.");
              if (!visible(d)) {
                if (!confirm(`Add ${m.name} on ${shell.currentNode().name} to the shared dashboard “${d.name}”?`)) return;
                d.visible[key] = true;
                shell.saveSharedDashboards("Card added");
              }
              shell.selectDashboard(d.id);
            });
            picker.onchange = () => { place.textContent = destination() && visible(destination()) ? "View dashboard" : "Add to dashboard"; };
            picker.onchange();
          }
        }
        if (!m.enabled || j.status === "failed") add("Module settings", settings);
        add("Edit module", () => choose(v,m.id));
        if (m.enabled && j.status !== "failed") add("Module settings", settings, details);
      } else add("Refresh modules", () => poll(v,true));
      if (hasViewer) talk();
    } else {
      const conflict = issue(j) === "source_changed";
      const taken = issue(j) === "id_taken";
      const review = j.status === "review";
      const canFix = v.options && !conflict && (j.kind !== "edit" || (j.base_digest && m));
      if (j.status === "interrupted" && hasViewer) talk();
      if (conflict && m) add("Edit latest version", () => choose(v, m.id, null, j.prompt));
      if (v.options && (review || conflict || j.status === "interrupted")) {
        add(review ? "Review changes" : "Compare source", () => changes(v,j));
      }
      if (canFix) add(review ? "Revise with agent" : "Fix with agent", () => {
        const instruction = taken ? "Choose an unused module ID and fix the collision." : review ? "" :
          `Fix the workshop and validate the result.${j.error ? ` Diagnostic: ${j.error}` : ""}`;
        choose(v, j.kind === "edit" ? j.module_id : null, j, instruction ? `${instruction}\n\nOriginal request: ${j.prompt}` : "");
      });
      if (taken && m) add("Edit installed module", () => choose(v, m.id));
      if (v.options && !review && !conflict && j.status !== "interrupted") add("Compare source", () => changes(v,j));
      if (!review && j.can_recover && (!j.progress?.review || v.options)) {
        add(j.progress?.review ? "Validate for review" : "Recover result", () => recover(v, j), conflict || taken ? details : actions);
      }
      if (hasViewer && j.status !== "interrupted") talk();
      if (!review && (j.kind !== "edit" || m)) add("Reuse request", () =>
        choose(v, j.kind === "edit" ? j.module_id : null, null, j.prompt));
      if (review && v.ready && !v.options) actions.append("Refresh or update this machine to review the pending build.");
    }
    if (!active(j)) add(j.status === "review" ? "Discard workshop" : "Remove session", () => remove(v,j), details);
    times(v);
  }

  async function log(v, m) {
    const extra = $("buildExtra");
    const { moduleAdmin } = await import("./admin.js");
    const text = await moduleAdmin(global.OrqellaApi, v.node).log(m.id, v.controller.signal);
    if (!extra.isConnected) return;
    const pre = document.createElement("pre");
    pre.className = "build-log";
    pre.textContent = text || "No backend log yet.";
    extra.replaceChildren(pre);
    extra.hidden = false;
    pre.scrollTop = pre.scrollHeight;
  }

  async function recover(v, j) {
    const action = j.progress?.review ? "Validate for review" : "Validate and install";
    if (!confirm(`${action} on ${shell.currentNode().name}? Check that the agent has finished and inspect the workshop files first. Edits require unchanged source; new modules require an unused ID.`)) return;
    try {
      await (await v.workshop).recover(j);
    }
    finally { await poll(v,true); }
  }

  async function changes(v, j) {
    const extra = $("buildExtra");
    const { data, apply } = await (await v.workshop).compare(j, v.controller.signal);
    if (!current(v) || !extra.isConnected) return;
    const { manifest: m, comparison, previous_permissions: previous = [] } = data;
    const permissions = m?.permissions || [];
    const removed = previous.filter(p => !permissions.includes(p));
    const files = comparison.files || [];
    const omitted = comparison.truncated || files.some(f => f.omitted);
    extra.hidden = false;
    extra.innerHTML = `<div class="row spread"><h3>Workshop changes</h3><button class="button ghost small-button" id="hideChanges">Close</button></div>
      ${m ? `<p><b>${esc(m.name)}</b> · ${esc(m.version)} · ${esc(m.id)}</p>
        <p>Requested permissions: ${esc(permissions.map(p => previous.includes(p) ? p : `+ ${p}`).join(", ") || "None")}</p>
        ${removed.length ? `<p>Removed: ${esc(removed.join(", "))}</p>` : ""}
        ${m.backend === "sidecar" ? `<p>Backend: ${esc(m.backend_command?.join(" ") || "Platform artifact")}${m.backend_sandbox === false ? " · unsandboxed" : ""}</p>
          <p>Read paths: ${esc(m.backend_read_paths?.join(", ") || "None")}</p>` : ""}` : "<p>No readable manifest.</p>"}
      <p class="small muted">${esc(summary(comparison))} · compared with ${j.installed_path ? "current installed source" : "an empty folder"}</p>
      ${omitted ? `<p class="build-error">Some files are binary or exceed preview limits. Inspect the full workshop at <code>${esc(j.workspace)}</code>.</p>` : ""}
      ${files.map(f => `<details><summary>${esc(f.kind)} · ${esc(f.path)}</summary>
        ${f.omitted ? "<p>Full comparison unavailable here.</p>" : ""}
        ${f.before != null ? `<small>Installed</small><pre class="build-log">${esc(f.before)}</pre>` : ""}
        ${f.after != null ? `<small>Proposed</small><pre class="build-log">${esc(f.after)}</pre>` : ""}</details>`).join("")}`;
    $("hideChanges").onclick = () => { extra.replaceChildren(); extra.hidden = true; };
    if (apply) {
      const button = document.createElement("button");
      button.className = "button";
      button.textContent = j.kind === "edit" ? "Apply edit" : "Install module";
      button.onclick = async () => {
        if (!current(v) || !extra.isConnected) return;
        if (!confirm(`${button.textContent} on ${shell.currentNode().name}? Previously granted permissions may already be active. New sensitive permissions require separate approval.`)) return;
        button.disabled = true;
        try {
          await apply();
        } catch (error) {
          shell.toast("Could not confirm installation", error.message, "bad");
        } finally {
          await poll(v,true);
        }
      };
      extra.append(button);
    }
    $("hideChanges").focus({ preventScroll: true });
    extra.scrollIntoView({ block: "nearest" });
  }

  global.OrqellaBuild = { install, renderBuild, edit, unmount, focusJob, returning, updateReturnLink, hasDrafts, endSession, clearSaved };
})(typeof window !== "undefined" ? window : globalThis);
