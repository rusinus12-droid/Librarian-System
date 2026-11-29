'use strict';
// State-led direct recall. Existing records stay the sources; nothing is built or published.
// `tokenizer` is LIBRA's recall tokenizer (particle stripping, Hangul/CJK grams). Without it
// a plain word split is used, which is enough for unit checks of the selection rules.
module.exports = function createLibraStateMemoryEngine({ fingerprint, tokenizer = null }) {
  const axes = Object.freeze(['characters', 'relationships', 'world', 'narrative']);
  const labels = Object.freeze({ characters: '인물', relationships: '관계', world: '세계', narrative: '서사' });
  const array = value => Array.isArray(value) ? value : [];
  const normalize = value => String(value || '').normalize('NFKC').toLowerCase();
  const KOREAN_PARTICLE_RE = /(?:으로|에서|에게|한테|께서|까지|부터|처럼|보다|하고|이랑|랑|들과|들은|들이|들을|들의|들|은|는|이|가|을|를|에|께|로|와|과|도|만|의)$/u;
  const stemKoreanWord = word => {
    if (!word || word.length < 2 || !/[가-힣]/u.test(word)) return word;
    const stem = word.replace(KOREAN_PARTICLE_RE, '');
    return stem.length >= 2 ? stem : word;
  };
  const wordMatchesDoc = (doc, word) => {
    if (!doc || !word) return false;
    if (doc.includes(word)) return true;
    const stem = stemKoreanWord(word);
    return stem !== word && doc.includes(stem);
  };

  const tokens = value => [...new Set(normalize(value)
    .split(/[^\p{L}\p{N}_]+/u).filter(word => word.length > 0))];

  const charNgrams = (value, limit = 160) => {
    const cleaned = normalize(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!cleaned) return [];
    const grams = new Set();
    for (let i = 0; i < cleaned.length - 1 && grams.size < limit; i++) {
      const bi = cleaned.slice(i, i + 2);
      if (bi.trim()) grams.add(bi);
      if (i < cleaned.length - 2 && grams.size < limit) {
        const tri = cleaned.slice(i, i + 3);
        if (tri.trim()) grams.add(tri);
      }
    }
    return [...grams];
  };

  const exactSignalFromNormalized = (doc, q, qWords) => {
    if (!q || !doc) return 0;
    if (doc.includes(q)) return 1.0;
    if (!qWords.length) return 0;
    const matched = qWords.filter(word => wordMatchesDoc(doc, word)).length;
    return matched / qWords.length;
  };
  const exactSignal = (text, query) => {
    const doc = normalize(text), q = normalize(query).trim();
    if (!q || !doc) return 0;
    return exactSignalFromNormalized(doc, q, tokens(q));
  };

  const charNgramSignal = (queryGrams, docGramsSet) => {
    if (!queryGrams.length || !docGramsSet.size) return 0;
    let overlap = 0;
    for (const g of queryGrams) if (docGramsSet.has(g)) overlap++;
    const coverage = overlap / queryGrams.length;
    const jaccard = overlap / (queryGrams.length + docGramsSet.size - overlap || 1);
    return Math.min(1, Math.max(0, coverage * 0.75 + jaccard * 0.25));
  };

  const bm25Score = (queryWords = [], docWords = [], docFreq = new Map(), docCount = 1, avgDocLen = 1, k1 = 1.2, b = 0.75) => {
    if (!queryWords.length || !docWords.length) return 0;
    const tfMap = new Map();
    for (const w of docWords) tfMap.set(w, (tfMap.get(w) || 0) + 1);
    const docLen = docWords.length;
    const norm = 1 - b + b * (docLen / Math.max(1, avgDocLen));
    let raw = 0, maxRaw = 0;
    for (const word of queryWords) {
      const df = Math.max(1, docFreq.get(word) || 1);
      const idf = Math.log(1 + ((docCount - df + 0.5) / (df + 0.5)));
      const tf = tfMap.get(word) || 0;
      if (tf > 0) raw += idf * ((tf * (k1 + 1)) / (tf + k1 * norm));
      maxRaw += idf * (k1 + 1);
    }
    return maxRaw > 0 ? Math.min(1, Math.max(0, raw / maxRaw)) : 0;
  };

  // ── Term statistics (BM25 / BM25F) ───────────────────────────────────────────────
  const termFrequency = value => {
    if (tokenizer && typeof tokenizer.bm25TermFrequency === 'function') return tokenizer.bm25TermFrequency(value);
    const tf = new Map(); let length = 0;
    for (const word of normalize(value).split(/[^\p{L}\p{N}_]+/u)) if (word) { tf.set(word, (tf.get(word) || 0) + 1); length++; }
    return { tf, length };
  };
  const queryTerms = value => [...termFrequency(value).tf.keys()].slice(0, 240);
  // Field weights follow the HAYAKU reference: short identifying fields count more and
  // are normalized less by their length than a long body.
  const CATALOG_FIELDS = Object.freeze({ title: { weight: 2.0, b: 0.30 }, summary: { weight: 2.2, b: 0.50 }, terms: { weight: 1.05, b: 0.25 } });
  const TEXT_FIELDS = Object.freeze({ text: { weight: 1, b: 0.75 } });
  const buildCorpus = (documents, fields = TEXT_FIELDS) => {
    const docs = array(documents), docFreq = new Map(), totals = Object.fromEntries(Object.keys(fields).map(name => [name, 0]));
    for (const doc of docs) {
      const seen = new Set();
      for (const name of Object.keys(fields)) {
        const field = doc?.[name]; if (!field) continue;
        totals[name] += field.length;
        for (const term of field.tf.keys()) seen.add(term);
      }
      for (const term of seen) docFreq.set(term, (docFreq.get(term) || 0) + 1);
    }
    return { size: docs.length, docFreq, fields,
      averageLength: Object.fromEntries(Object.keys(fields).map(name => [name, docs.length ? Math.max(1, totals[name] / docs.length) : 1])) };
  };
  // Normalized to 0..1 against the best score the query could reach in this corpus.
  const bm25fScore = (terms = [], doc = {}, corpus = null, k1 = 1.2) => {
    if (!terms.length || !corpus?.size) return 0;
    let raw = 0, best = 0;
    for (const term of terms) {
      const df = corpus.docFreq.get(term) || 0;
      const idf = Math.log(1 + ((corpus.size - df + 0.5) / (df + 0.5)));
      best += idf;
      let weighted = 0;
      for (const [name, rule] of Object.entries(corpus.fields)) {
        const field = doc[name], frequency = field?.tf.get(term) || 0;
        if (!frequency) continue;
        weighted += rule.weight * frequency / Math.max(0.15, 1 - rule.b + rule.b * (field.length / corpus.averageLength[name]));
      }
      if (weighted > 0) raw += idf * weighted / (weighted + k1);
    }
    return best > 0 ? Math.min(1, raw / best) : 0;
  };

  // ── Identity: one entity, several written names ──────────────────────────────────
  // Names and aliases come from the State head, so no registry read is added.
  const entityTable = head => {
    const table = [];
    for (const axis of ['characters', 'world']) for (const entity of array(head?.[axis])) {
      const names = [...new Set([entity?.name, entity?.label, ...array(entity?.aliases), ...array(entity?.state?.aliases)]
        .map(name => normalize(name).trim()).filter(name => name.length >= 2))];
      if (entity?.id && names.length) table.push({ id: String(entity.id), axis, names });
    }
    return table;
  };
  const entityMentionedIn = (body, name) => {
    if (!body || !name) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (/^[a-z0-9 _-]+$/i.test(name)) {
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(body);
    }
    return new RegExp(`(?:^|[^가-힣a-z0-9])${escaped}(?:$|[^가-힣a-z0-9]|(?:은|는|이|가|을|를|의|에|에게|에서|와|과|도|만|로|으로|께서|한테|랑|이랑|야|아|씨|님|군|양)(?:$|[^가-힣a-z0-9]))`, 'u').test(body);
  };
  const mentionedEntities = (text, table) => {
    const body = normalize(text), found = new Set();
    if (body) for (const entity of array(table)) if (entity.names.some(name => entityMentionedIn(body, name))) found.add(entity.id);
    return found;
  };
  const identitySignal = (queryEntities, text, table) => {
    if (!queryEntities?.size) return 0;
    const found = mentionedEntities(text, table); let shared = 0;
    for (const id of queryEntities) if (found.has(id)) shared++;
    return shared / queryEntities.size;
  };
  // A lens note has no stored domain. Its people and the entities it names decide the axis.
  const classifyAxis = (text, { people = [], entities = [] } = {}) => {
    const found = mentionedEntities(text, entities), byId = new Map(array(entities).map(entity => [entity.id, entity.axis]));
    const characters = Math.max(array(people).filter(Boolean).length, [...found].filter(id => byId.get(id) === 'characters').length);
    if (characters >= 2) return 'relationships';
    if (characters === 1) return 'characters';
    return [...found].some(id => byId.get(id) === 'world') ? 'world' : 'narrative';
  };

  // ── Micro candidate discovery ────────────────────────────────────────────────────
  // `index` maps a turn to the search text already stored on its Micro head. Ranking it
  // lets an old turn be read because it matches, not only because it is recent.
  // `scene` is an optional second, weighted query ({ query, weight }). The turns each query
  // matches are fused by weighted reciprocal rank before recency fills the rest. Completeness
  // (matches/matchesRead) stays defined by the primary query. `semanticScores` (turn -> 0..1) are
  // stored Micro vector scores, already fused with the scene; they join the primary match score.
  const rankMicroTurns = ({ turns = [], index = null, query = '', evidenceTurns = [], limit = 12, entities = [], scene = null, semanticScores = null, intent = 'mixed' } = {}) => {
    const allowed = new Set(array(turns).map(Number)), cap = Math.max(0, Math.floor(Number(limit) || 0));
    const chosen = [], taken = new Set();
    const take = (turn, reason) => { if (chosen.length < cap && allowed.has(turn) && !taken.has(turn)) { taken.add(turn); chosen.push({ turn, reason }); } };
    const evidence = [...new Set(array(evidenceTurns).map(Number))].filter(turn => allowed.has(turn));
    const q = normalize(query).trim(), entries = index instanceof Map ? [...index].filter(([turn]) => allowed.has(Number(turn))) : [];
    let matches = 0, matchedTurns = [], sceneMatches = 0;
    if (q && entries.length) {
      // Past-memory recall must preserve most candidate slots for corpus search; only a small
      // upfront quota goes to current State's backing turns when there is a query.
      const upfrontStateCap = ['history', 'detail'].includes(intent) ? 0
        : intent === 'current' ? Math.min(2, Math.ceil(cap / 4)) : Math.min(1, Math.floor(cap / 3));
      for (const turn of evidence.slice(0, upfrontStateCap)) take(turn, 'state_evidence');
      const docs = entries.map(([turn, text]) => ({ turn: Number(turn), body: String(text || ''), text: termFrequency(text) }));
      const corpus = buildCorpus(docs);
      const dense = turn => semanticScores instanceof Map ? Math.max(0, Math.min(1, Number(semanticScores.get(turn)) || 0)) : 0;
      const matchOrder = (queryValue, withDense = false) => {
        const terms = queryTerms(queryValue), queryEntities = mentionedEntities(queryValue, entities);
        return docs.map(doc => ({ turn: doc.turn,
          score: bm25fScore(terms, doc, corpus) + 0.5 * identitySignal(queryEntities, doc.body, entities) + 0.25 * exactSignal(doc.body, queryValue)
            + (withDense ? 2 * dense(doc.turn) : 0) }))
          .filter(row => row.score > 0.02).sort((a, b) => b.score - a.score || b.turn - a.turn).map(row => row.turn);
      };
      matchedTurns = matchOrder(q, true);
      matches = matchedTurns.length;
      let order = matchedTurns, sceneOnly = new Set();
      const sceneQuery = scene && Number(scene.weight) > 0 ? normalize(scene.query || '').trim() : '';
      if (sceneQuery) {
        const sceneTurns = matchOrder(sceneQuery), primary = new Set(matchedTurns);
        sceneMatches = sceneTurns.length;
        sceneOnly = new Set(sceneTurns.filter(turn => !primary.has(turn)));
        order = fuseRankedLists([{ items: matchedTurns, weight: 1 }, { items: sceneTurns, weight: Number(scene.weight) }], turn => turn);
      }
      // Keep a minimal 1-turn floor when search found matches so a fresh event still gets checked.
      const recentFloor = matchedTurns.length > 0 ? Math.min(1, cap) : Math.min(2, cap);
      for (const turn of order) { if (chosen.length >= cap - recentFloor) break; take(turn, sceneOnly.has(turn) ? 'scene_match' : 'index_match'); }
      for (const turn of evidence) { if (chosen.length >= cap - recentFloor) break; take(turn, 'state_evidence'); }
    } else {
      for (const turn of evidence.slice(0, Math.ceil(cap / 2))) take(turn, 'state_evidence');
    }
    for (const turn of [...allowed].sort((a, b) => b - a)) take(turn, 'recent');
    return { turns: chosen.map(row => row.turn), reasons: Object.fromEntries(chosen.map(row => [row.turn, row.reason])),
      indexed: entries.length, matches, matchesRead: chosen.filter(row => row.reason === 'index_match').length,
      matchedTurns, sceneMatches };
  };
  // Weighted reciprocal-rank fusion of ranked lists from several queries. The first list is the
  // primary query; an item's position in any list counts, weighted by that list's weight.
  const fuseRankedLists = (lists = [], keyOf = item => item, limit = Infinity, k = 60) => {
    const rows = new Map();
    array(lists).forEach(({ items = [], weight = 1 } = {}, listIndex) => {
      array(items).forEach((item, rank) => {
        const key = keyOf(item), row = rows.get(key) || { item, score: 0, first: [listIndex, rank] };
        row.score += Math.max(0, Number(weight) || 0) / (k + rank + 1);
        rows.set(key, row);
      });
    });
    const ordered = [...rows.values()].sort((a, b) => b.score - a.score || a.first[0] - b.first[0] || a.first[1] - b.first[1]);
    const cap = Number.isFinite(Number(limit)) ? Math.max(0, Math.floor(Number(limit))) : ordered.length;
    return ordered.slice(0, cap).map(row => row.item);
  };

  // Standalone composite relevance score for string pairs.
  const scorePrecomputed = (doc, dGrams, q, qWords, qGrams) => {
    if (!q || !doc) return 0;
    const wordMatches = qWords.filter(w => wordMatchesDoc(doc, w));
    if (!wordMatches.length && !doc.includes(q)) {
      const ngramMatch = charNgramSignal(qGrams, dGrams);
      return ngramMatch >= 0.4 ? Number((ngramMatch * 1.5).toFixed(4)) : 0;
    }
    const tokenScore = wordMatches.reduce((sum, token) => sum + (1 + Math.min(token.length, 12) / 12), 0);
    const exact = doc.includes(q) ? 2.0 : 0;
    const ngramBonus = charNgramSignal(qGrams, dGrams) * 1.2;
    return Number((tokenScore + exact + ngramBonus).toFixed(4));
  };
  const score = (text, query) => {
    const q = normalize(query).trim();
    if (!q) return 0;
    const doc = normalize(text);
    if (!doc) return 0;
    return scorePrecomputed(doc, new Set(charNgrams(doc, 80)), q, tokens(q), charNgrams(q, 40));
  };

  const sparseRrfFusion = (rows = [], signalNames = ['bm25', 'charNgram', 'exact', 'anchor'], k = 60, blend = 0.20) => {
    const rowList = array(rows);
    if (!rowList.length) return [];
    const ranked = {};
    for (const signal of signalNames) {
      const sorted = rowList
        .map((row, index) => ({ index, val: Number(row.signals?.[signal] || 0) }))
        .filter(item => item.val > 0.0001)
        .sort((a, b) => b.val - a.val || a.index - b.index);
      ranked[signal] = new Map(sorted.map((item, rank) => [item.index, rank + 1]));
    }
    let maxRrf = 0;
    const rrfValues = rowList.map((_, index) => {
      let rrf = 0;
      for (const signal of signalNames) {
        const rank = ranked[signal]?.get(index);
        if (rank !== undefined) rrf += 1 / (k + rank);
      }
      if (rrf > maxRrf) maxRrf = rrf;
      return rrf;
    });
    return rowList.map((row, index) => {
      const normRrf = maxRrf > 0 ? rrfValues[index] / maxRrf : 0;
      const base = Number(row.score || 0);
      const blended = Number((base * (1 - blend) + normRrf * blend * 1.5).toFixed(4));
      return {
        ...row,
        score: blended,
        scoreBreakdown: {
          ...(row.signals || {}),
          rrfScore: Number(normRrf.toFixed(4)),
          scoreBeforeRrf: Number(base.toFixed(4))
        }
      };
    });
  };

  const extractCanonicalSearchMetadata = (memory = {}) => {
    const artifact = memory?.canonicalArtifact || {};
    const summary = String(memory?.summary || artifact?.summary || memory?.text || '').trim();
    const title = String(memory?.title || artifact?.title || '').trim();
    const vFacts = Array.isArray(artifact?.facts) ? artifact.facts : [];
    const priorityRank = fact => {
      const key = String(fact?.claimKind || fact?.domain || '').trim().toLowerCase();
      if (key === 'event' || key === 'turning_point') return 0;
      if (key === 'thread' || key === 'relationship' || key === 'story_arc') return 1;
      return 2;
    };
    const prioritizedFacts = [...vFacts].sort((a, b) => priorityRank(a) - priorityRank(b));
    const legacyFacts = Array.isArray(artifact?.chronology) ? artifact.chronology : [];
    const entityNames = (Array.isArray(artifact?.entities) ? artifact.entities : [])
      .slice(0, 16)
      .flatMap(ent => [ent?.name, ent?.canonicalName, ...(Array.isArray(ent?.aliases) ? ent.aliases.slice(0, 2) : [])])
      .map(v => String(v || '').trim())
      .filter(Boolean);
    const factTexts = [...prioritizedFacts, ...legacyFacts]
      .slice(0, 14)
      .map(f => String(f?.text || f?.summary || f?.value || '').trim())
      .filter(Boolean);
    const combined = [title, summary, ...entityNames, ...factTexts].join(' ');
    const words = [...new Set(tokens(combined).map(stemKoreanWord).filter(Boolean))].slice(0, 48);
    const fallbackBody = summary || factTexts.slice(0, 3).join(' · ');
    const searchText = [title, fallbackBody].filter(Boolean).join(' · ').slice(0, 600);
    return {
      title,
      summary,
      searchText: searchText || summary,
      searchTerms: words,
      recallTerms: words.slice(0, 16)
    };
  };

  const upgradeCanonicalManifestSearchMetadata = async (manifest, getMemory = null) => {
    if (!manifest || typeof manifest !== 'object') return { upgraded: 0, total: 0 };
    const allRefs = [
      ...array(manifest.inheritedMemories),
      ...Object.values(manifest.memories || {})
    ].filter(ref => ref?.key);
    let upgraded = 0;
    for (const ref of allRefs) {
      if (!ref.searchTerms || !ref.searchText) {
        let meta = null;
        if (typeof getMemory === 'function') {
          try {
            const memory = await getMemory(ref);
            if (memory) meta = extractCanonicalSearchMetadata(memory);
          } catch (_) {}
        }
        if (!meta) meta = extractCanonicalSearchMetadata(ref);
        if (meta.searchTerms?.length || meta.searchText) {
          if (!ref.searchTerms) ref.searchTerms = meta.searchTerms;
          if (!ref.searchText) ref.searchText = meta.searchText;
          if (!ref.recallTerms) ref.recallTerms = meta.recallTerms;
          if (!ref.title && meta.title) ref.title = meta.title;
          upgraded++;
        }
      }
    }
    return { upgraded, total: allRefs.length };
  };

  const axisFor = domain => ({ character: 'characters', characters: 'characters', relationship: 'relationships', relationships: 'relationships',
    world: 'world', narrative: 'narrative', event: 'narrative', chronology: 'narrative' })[domain] || 'narrative';

  const TRANSIENT_HOOK_RE = /(?:잠시|잠깐|대기|기다림|기다리|신호|따라가|따라오|선택지|직후|곧바로|방금|wait(?:ing)?\s+for|signal|follow\s+(?:him|her|them)|immediate\s+choice)/i;
  const DURABLE_HOOK_RE = /(?:약속|계약|맹세|비밀|단서|마감|시험|임무|퀘스트|복수|수사|의뢰|목표|위협|저주|promise|contract|vow|secret|clue|deadline|exam|quest|mission|oath)/i;

  const isStaleTransientHook = (entity, head) => {
    const label = [entity?.title, entity?.summary, entity?.description, entity?.text].filter(Boolean).join(' ');
    if (!label || !TRANSIENT_HOOK_RE.test(label) || DURABLE_HOOK_RE.test(label)) return false;
    const throughTurn = Number(head?.throughTurn || 0);
    const refTurn = Number(entity?.lastTurn || entity?.firstTurn || entity?.evidence?.turn || 0);
    return throughTurn > 0 && refTurn > 0 && (throughTurn - refTurn) >= 3;
  };

  const computeStoryClockDecay = (rowTurn, storyClock) => {
    if (!storyClock || typeof storyClock !== 'object') return 0;
    const curTurn = Number(storyClock.currentTurn);
    if (!Number.isFinite(curTurn)) return 0;
    const t = Number(rowTurn || 0);
    const turnGap = Math.max(0, curTurn - (Number.isFinite(t) ? t : 0));
    const orderScore = 1 / Math.sqrt(1 + turnGap / 120);
    const curDay = Number(storyClock.currentStoryDay);
    const mapObj = storyClock.daysByTurn;
    const rowDayRaw = mapObj instanceof Map ? mapObj.get(t) : (mapObj && typeof mapObj === 'object' ? mapObj[t] : undefined);
    const rowDay = Number(rowDayRaw);
    if (Number.isFinite(curDay) && Number.isFinite(rowDay)) {
      const dayGap = Math.max(0, curDay - rowDay);
      const storyScore = 1 / Math.sqrt(1 + dayGap / 15);
      return 0.8 * storyScore + 0.2 * orderScore;
    }
    return orderScore;
  };

  const stateRows = (head, options = {}) => {
    const rows = [];
    if (!head) return rows;
    const includeClosed = options?.includeClosed === true;
    const closedLifecycleIds = includeClosed
      ? new Set()
      : new Set(array(head.narrative?.closedThreads).map(t => t?.lifecycleId || t?.id).filter(Boolean));
    const names = new Map(axes.slice(0, 3).flatMap(axis => array(head[axis])).filter(row => row.id && row.name).map(row => [row.id, row.name]));
    const display = value => Array.isArray(value) ? value.map(display) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, display(item)])) : names.get(value) || value;
    const fieldLabels = { holderRef:'소지자',ownerRef:'소유자',locationRef:'위치',parentRef:'상위 장소',managerRef:'관리 주체',containerRef:'보관 위치',
      appearance:'외형',background:'배경',personality:'성격',speech:'말투',habits:'습관',abilities:'능력',goals:'목표',emotions:'감정',mood:'기분',
      knowledge:'알고 있는 내용',preferences:'선호',boundaries:'경계',affiliations:'소속',condition:'상태',doorStatus:'문 상태',value:'내용',
      summary:'요약',title:'제목',status:'진행 상태',participants:'관련 인물',resolvedTurn:'종결 기록 턴',description:'설명',rule:'규칙',interpretation:'해석',momentum:'서사 흐름',
      scopeRef:'적용 대상',exceptions:'예외',effect:'효과',personTempRef:'인물',organizationTempRef:'조직',text:'내용',
      organizationRef:'조직',access:'접근 조건',affiliation:'소속',locks:'제약',notes:'비고',detail:'세부 내용',time:'시점',count:'수량',locked:'잠금 여부',
      trust:'신뢰',affection:'호감',attitude:'태도',closeness:'친밀도',tension:'긴장',dynamic:'관계 양상',role:'관계',feelings:'감정' };
    const statuses = { open:'미해결',active:'진행 중',resolved:'해결됨',closed:'종결됨',pending:'보류 중',unknown:'알 수 없음' };
    const metadata = new Set(['evidenceSpans','evidenceRefs','firstTurn','lastTurn','identityEvidence','aliasEvidence',
      'fieldEvidence','fieldCandidates','clearedFieldEvidence','fieldCorrectionProvenance','clearedFieldCorrectionProvenance',
      'microProjection','responseAuthority','correctionProvenance','basis','sourceDigest','schema','worldlineId']);
    const format = value => Array.isArray(value) ? value.map(format).filter(Boolean).join('; ')
      : value && typeof value === 'object' ? Object.entries(value).filter(([key])=>!metadata.has(key) && !['id','lifecycleId','tempId'].includes(key))
        .map(([key,item])=>{const text=format(item);return text ? `${fieldLabels[key] || key}: ${text}` : '';}).filter(Boolean).join(' · ')
      : value == null ? '' : typeof value === 'boolean' ? (value ? '예' : '아니오') : String(value);
    const unresolved = value => typeof value === 'string' ? /^ce_/.test(value)
      : Array.isArray(value) ? value.some(unresolved) : value && typeof value === 'object' ? Object.values(value).some(unresolved) : false;
    const add = (axis, entity, index, parentGroup = '') => {
      if (!entity || typeof entity !== 'object') return;
      if (!includeClosed && axis === 'narrative') {
        const entityStatus = String(entity.status || '').toLowerCase();
        if (parentGroup === 'locks' && (entityStatus === 'released' || entityStatus === 'resolved' || entityStatus === 'closed')) return;
        if (parentGroup === 'threads') {
          if (entity.lifecycleId && closedLifecycleIds.has(entity.lifecycleId)) return;
          if ((entityStatus === 'resolved' || entityStatus === 'closed')
            && (options?.pruneResolvedHooks === true || (Number(head.throughTurn || 0) > 0 && Number(entity.resolvedTurn || 0) > 0 && (Number(head.throughTurn) - Number(entity.resolvedTurn)) >= 3))) {
            return;
          }
          if (isStaleTransientHook(entity, head)) return;
        }
      }
      const name = String(entity.name || entity.label || entity.title || names.get(entity.subjectId) || labels[axis])
        + (axis === 'relationships' && entity.targetId ? ' → ' + (names.get(entity.targetId) || '대상') : '');
      const values = entity.state && typeof entity.state === 'object' ? entity.state : entity;
      for (const [field, value] of Object.entries(values)) {
        if (/^(?:id|name|label|aliases|kind|type|lifecycleId|subjectId|targetId|tempId|fieldEvidence|evidence|evidenceSpans|evidenceRefs|firstTurn|lastTurn|identityEvidence|aliasEvidence|fieldCandidates|clearedFieldEvidence|fieldCorrectionProvenance|clearedFieldCorrectionProvenance|correctionProvenance|updatedAt|createdAt|responseAuthority|domainStatus|basis|sourceDigest|worldlineId|schema|throughTurn|throughSessionEpoch)$/.test(field)
          || metadata.has(field) || value == null || value === '' || field.startsWith('_') || (field==='title' && entity.title)
          || Array.isArray(value) && !value.length) continue;
        const shown = display(value);
        if (unresolved(shown)) continue;
        // The chat turn a thread closed on is a position in the chat, not story content: not shown.
        if (field === 'resolvedTurn') continue;
        const readable = field === 'status' ? statuses[String(shown)] || format(shown) : format(shown);
        if (!readable) continue;
        const labelText = fieldLabels[field] || field;
        const text = `${labels[axis]} · ${name} · ${labelText} (${field}): ${typeof shown === 'string' ? shown : readable}`;
        const promptText = `${name} — ${labelText}: ${readable}`;
        const stateGroup = parentGroup === 'locks' || field === 'locks' ? 'constraint' : (parentGroup === 'momentum' || field === 'momentum' ? 'momentum' : '');
        const evidence = entity.fieldEvidence?.[field] || entity.evidence || head.domainStatus?.[axis]?.evidence || null;
        const evidenceKeys = evidence?.schema === 'libra.micro_state_field_evidence.v1'
          ? ['micro:' + evidence.analysisRevisionId + ':' + evidence.claimDigest]
          : evidence?.memoryId && evidence?.revision != null ? array(evidence.assertionIds).map(id => 'canonical:' + evidence.memoryId + ':' + evidence.revision + ':' + id) : [];
        rows.push({ id: 'state:' + fingerprint(JSON.stringify([axis, entity.id || index, field, value])), family: 'state', axis, text, promptText,
          entityGroupKey: stateGroup ? `narrative:${stateGroup}:${name}` : `${axis}:${name}`, entityName: name, stateField: field,
          ...(stateGroup ? { stateGroup } : {}),
          turn: Number(evidence?.turn || evidence?.sourceTurnRange?.end || head.throughTurn || 0), evidence, evidenceKeys, factText: readable,
          stateStatus: head.responseAuthority?.pending || head.responseAuthority?.current === false ? 'last_known' : 'current' });
      }
    };
    for (const axis of axes.slice(0, 3)) array(head[axis]).forEach((entity, index) => add(axis, entity, index));
    if (head.narrative) {
      for (const [field, value] of Object.entries(head.narrative)) {
        if (metadata.has(field)) continue;
        if (!includeClosed && (field === 'closedThreads' || field === 'resolvedArcs')) continue;
        if (Array.isArray(value)) value.forEach((entity, index) => add('narrative', typeof entity === 'object' ? entity : { [field]: entity }, field + index, field));
        else if (typeof value === 'string' && !/^(schema|status|updatedAt|worldlineId)$/.test(field)) add('narrative', { [field]: value }, field, field);
      }
    }
    return rows;
  };

  // `scene` is an optional second, weighted query ({ query, weight, semanticScores }). The two
  // queries' matching refs are fused by weighted reciprocal rank; refs that match neither keep
  // the current query's order after them. Without a scene the ranking is the single-query one.
  const rankCatalog = (refs, query, state = [], limit = 16, { entities = [], semanticScores = new Map(), scene = null, storyClock = null } = {}) => {
    const evidenceIds = new Set(state.map(row => row.evidence?.memoryId).filter(Boolean));
    const refList = array(refs);
    if (!refList.length) return [];
    const decayWeight = storyClock ? Math.min(0.25, Math.max(0, Number(storyClock.weight ?? 0.08))) : 0;
    const rankRows = (queryValue, semanticMap) => {
      const q = normalize(queryValue).trim();
      const qWords = q ? tokens(q) : [];
      const qGrams = q ? charNgrams(q, 40) : [];
      // Every ref is already in the manifest, so corpus statistics cost no read.
      const docs = q ? refList.map(ref => ({ title: termFrequency(ref.title || ''), summary: termFrequency(ref.searchText || ref.summary || ''),
        terms: termFrequency([...array(ref.searchTerms), ...array(ref.recallTerms)].join(' ')) })) : [];
      const corpus = q ? buildCorpus(docs, CATALOG_FIELDS) : null, terms = q ? queryTerms(q) : [];
      const queryEntities = q ? mentionedEntities(q, entities) : new Set();
      const scored = refList.map((ref, ordinal) => {
        const textFields = [ref.searchText, ref.summary, ref.title, array(ref.searchTerms).join(' '), array(ref.recallTerms).join(' ')].filter(Boolean).join(' ');
        const doc = q ? normalize(textFields) : '';
        const isAnchor = evidenceIds.has(ref.memoryId);
        const exactVal = q ? exactSignalFromNormalized(doc, q, qWords) : 0;
        const refGrams = q ? new Set(charNgrams(doc, 80)) : new Set();
        const ngramVal = q ? charNgramSignal(qGrams, refGrams) : 0;
        const bm25Val = q ? bm25fScore(terms, docs[ordinal], corpus) : 0;
        const identityVal = identitySignal(queryEntities, textFields, entities);
        const semanticVal = Math.max(0, Math.min(1, Number(semanticMap.get(ref.key)) || 0));
        const hasQueryMatch = exactVal > 0 || ngramVal >= 0.20 || bm25Val > 0 || identityVal > 0 || semanticVal > 0;
        const anchorVal = isAnchor ? (!q || hasQueryMatch ? 1.0 : 0.25) : 0;
        const anchorBonus = isAnchor ? (!q || hasQueryMatch ? 1.2 : 0.35) : 0;
        const base = anchorBonus + (q ? scorePrecomputed(doc, refGrams, q, qWords, qGrams) : 0) + identityVal + 4 * semanticVal;
        const decaySignal = (storyClock && base > 0) ? computeStoryClockDecay(ref.turnRange?.end || ref.turnRange?.start, storyClock) : 0;
        return {
          ref,
          ordinal,
          score: base + decayWeight * decaySignal,
          signals: { anchor: anchorVal, exact: exactVal, charNgram: ngramVal, bm25: bm25Val, identity: identityVal, semantic: semanticVal, ...(storyClock ? { storyClockDecay: decaySignal } : {}) }
        };
      });
      const fused = q ? sparseRrfFusion(scored, ['anchor', 'exact', 'charNgram', 'bm25', 'identity', 'semantic'], 60, 0.25) : scored;
      return fused.sort((a, b) => b.score - a.score || Number(b.ref.turnRange?.end || 0) - Number(a.ref.turnRange?.end || 0) || a.ordinal - b.ordinal);
    };
    const currentRanked = rankRows(query, semanticScores);
    let ranked = currentRanked;
    const sceneQuery = scene && Number(scene.weight) > 0 ? normalize(scene.query || '').trim() : '';
    if (sceneQuery) {
      const matching = rows => rows.filter(row => row.score > 0);
      const fusedMatches = fuseRankedLists([{ items: matching(currentRanked), weight: 1 },
        { items: matching(rankRows(sceneQuery, scene.semanticScores || new Map())), weight: Number(scene.weight) }], row => row.ref.key);
      const fusedKeys = new Set(fusedMatches.map(row => row.ref.key));
      ranked = [...fusedMatches, ...currentRanked.filter(row => !fusedKeys.has(row.ref.key))];
    }
    // State anchors can otherwise occupy the entire shortlist, even when an older
    // foreign-language match has the highest dense relevance. Reserve within the same cap.
    // The reservation reads the primary ranking, whose semantic scores already carry the
    // scene only at its weight.
    const dense = currentRanked.filter(row => row.signals.semantic > 0).sort((a,b) => b.signals.semantic - a.signals.semantic || b.score - a.score)
      .slice(0, Math.max(0, Math.floor(limit / 2)));
    const denseKeys = new Set(dense.map(row => row.ref.key));
    return [...dense, ...ranked.filter(row => !denseKeys.has(row.ref.key)).slice(0, Math.max(0, limit - dense.length))].map(row => row.ref);
  };

  // Candidate reads follow the delivery budget: at the standard budget (24 items) they equal
  // the configured caps, and a wider budget reads proportionally more so it can be filled.
  const allocationPlan = (query, lensSharePercent = 30, { maxItems = 24, canonicalCap = 16, microCap = 12, peerStateActive = false } = {}) => {
    if (!Number.isInteger(lensSharePercent) || lensSharePercent < 0 || lensSharePercent > 100) throw Error('LIBRA_MEMORY_WEIGHTS_INVALID');
    const q = normalize(query);
    const detail = /정확|그대로|원문|인용|뭐라고|무슨\s*말|대사|말투|수량|몇\s*개|\b(?:exact|verbatim|quote)\b/u.test(q);
    const history = /왜|어쩌다|경위|이유|원인|예전|과거|지난|그때|처음|이전|역사|어떻게.*(?:됐|되었|넘|전달)|\b(?:before|previous|history|why)\b/u.test(q);
    const current = /지금|현재|어디|상태|보유자|소유자|누가.*(?:보관|가지|갖고|들고)|\b(?:current|now|where|holder|owner)\b/u.test(q);
    const hybrid = !detail && history && current;
    const intent = detail ? 'detail' : hybrid ? 'mixed' : history ? 'history' : current ? 'current' : 'mixed';
    const order = intent === 'detail' ? ['micro','canonical','state'] : intent === 'history' ? ['canonical','micro','state'] : ['state','canonical','micro'];
    const scale = Math.min(4, Math.max(1, (Number(maxItems) || 24) / 24));
    const canonicalShare = intent === 'history' ? 1 : hybrid ? 0.65 : intent === 'mixed' ? 0.5 : 0.375;
    const canonicalCandidates = intent === 'current'
      ? Math.min(64, Math.max(Math.min(canonicalCap, 6), Math.ceil(canonicalShare * canonicalCap * scale)))
      : Math.min(64, Math.ceil(canonicalShare * canonicalCap * scale));
    const peerActive = Boolean(peerStateActive);
    const stateShareOfEvidence = peerActive
      ? (['history', 'detail'].includes(intent) ? 0.12 : intent === 'current' ? 0.35 : 0.18)
      : (['history', 'detail'].includes(intent) ? 0.18 : intent === 'current' ? 0.50 : 0.28);
    return { mode: 'query_adaptive', lensSharePercent, evidenceSharePercent: 100 - lensSharePercent, intent, order,
      budgetScale: Number(scale.toFixed(2)),
      canonicalCandidates,
      microCandidates: Math.min(32, Math.ceil((intent === 'detail' ? 1 : intent === 'mixed' ? 2 / 3 : 0.5) * microCap * scale)),
      peerStateActive: peerActive,
      stateShareOfEvidence };
  };
  const select = ({ rows = [], query = '', maxCharacters = 8000, maxItems = 24, minimumPerAxis = 2, plan = null, entities = [], scene = null, storyClock = null } = {}) => {
    if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 32 || maxCharacters > 100000
      || !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 256
      || !Number.isSafeInteger(minimumPerAxis) || minimumPerAxis < 0 || minimumPerAxis > 16) throw Error('LIBRA_STATE_POLICY_INVALID');
    const selectDecayWeight = storyClock ? Math.min(0.25, Math.max(0, Number(storyClock.weight ?? 0.08))) : 0;

    const validRows = array(rows).filter(row => row?.id && row.text && axes.includes(row.axis)
      && ['lens','canonical','micro','state'].includes(row.family));
    if (!validRows.length) {
      const coverage = Object.fromEntries(axes.map(axis => [axis, { available: 0, selected: 0, minimum: 0, reason: 'no_verified_data' }]));
      return { schema: 'libra.state_recall_selection.v1', engine: 'state_first', items: [], coverage,
        budget: { maxCharacters, usedCharacters: 0, maxItems }, graphBuilds: 0 };
    }

    const q = normalize(query).trim();
    const qWords = q ? tokens(q) : [];
    const qGrams = q ? charNgrams(q, 60) : [];
    const qScoreGrams = q ? charNgrams(q, 40) : [];
    // Term counts are kept: a row that repeats the queried word ranks above one that mentions it once.
    const docs = q ? validRows.map(row => ({ text: termFrequency(row.text) })) : [];
    const corpus = q ? buildCorpus(docs) : null, terms = q ? queryTerms(q) : [];
    const queryEntities = q ? mentionedEntities(q, entities) : new Set();
    const characterEntityIds = new Set(array(entities).filter(entity => entity.axis === 'characters').map(entity => entity.id));
    const queryCharacterEntities = new Set([...queryEntities].filter(id => characterEntityIds.has(id)));
    const sWeight = q && scene && Number(scene.weight) > 0 ? Math.min(1, Math.max(0, Number(scene.weight))) : 0;
    const sq = sWeight > 0 ? normalize(scene.text || scene.query || '').trim() : '';
    const sqActive = Boolean(sq && sq !== q);
    const sqWords = sqActive ? tokens(sq) : [];
    const sqGrams = sqActive ? charNgrams(sq, 60) : [];
    const sqEntities = sqActive ? mentionedEntities(sq, entities) : new Set();
    // Source statements behind a State field that answers the question travel with it
    // when the question asks how or what exactly, not what is true now.
    const linkedKeys = new Set();
    if (q && plan && plan.intent !== 'current') {
      const words = terms.filter(term => !/^[gc]:/.test(term));
      // Only the few State fields that best match the question pull their sources along.
      validRows.map((row, index) => ({ row, doc: docs[index].text })).filter(({ row, doc }) => row.family === 'state' && array(row.evidenceKeys).length
        && (words.some(term => doc.tf.has(term)) || identitySignal(queryEntities, row.text, entities) > 0))
        .map(item => ({ ...item, match: bm25fScore(terms, { text: item.doc }, corpus) })).sort((left, right) => right.match - left.match).slice(0, 4)
        .forEach(({ row }) => { for (const key of row.evidenceKeys) linkedKeys.add(key); });
    }

    const scoredCandidates = validRows.map((row, index) => {
      const doc = q ? normalize(row.text) : '';
      const dGrams = q ? new Set(charNgrams(doc, 80)) : new Set();
      const exactVal = q ? exactSignalFromNormalized(doc, q, qWords) : 0;
      const ngramVal = q ? charNgramSignal(qGrams, dGrams) : 0;
      const bm25Val = q ? bm25fScore(terms, docs[index], corpus) : 0;
      const identityVal = identitySignal(queryEntities, row.text, entities);
      const rowCharacterEntities = queryCharacterEntities.size
        ? [...mentionedEntities(row.text, entities)].filter(id => characterEntityIds.has(id))
        : [];
      const entityMismatch = queryCharacterEntities.size > 0
        && rowCharacterEntities.length > 0
        && !rowCharacterEntities.some(id => queryCharacterEntities.has(id))
        && (row.axis === 'characters' || row.axis === 'relationships' || row.family === 'lens');
      const linkedDoc = q && !entityMismatch && row.linkedSearchText ? normalize(row.linkedSearchText) : '';
      const linkedGrams = linkedDoc ? new Set(charNgrams(linkedDoc, 80)) : null;
      const linkedExact = linkedDoc ? exactSignalFromNormalized(linkedDoc, q, qWords) : 0;
      const linkedNgram = linkedDoc ? charNgramSignal(qGrams, linkedGrams) : 0;
      const linkedIdentity = linkedDoc ? identitySignal(queryEntities, row.linkedSearchText, entities) : 0;
      const linkedCausal = linkedDoc ? Math.min(0.6, 0.4 * linkedExact + 0.45 * linkedNgram + 0.25 * linkedIdentity) : 0;
      const linkedCausalStrong = linkedExact > 0 || linkedNgram >= 0.22 || linkedIdentity > 0;
      const linkedVal = row.family !== 'state' && !entityMismatch
        && (array(row.evidenceKeys).some(key => linkedKeys.has(key)) || linkedCausalStrong) ? 1 : 0;
      const semanticVal = q ? Math.max(0, Math.min(1, Number(row.semanticScore) || 0)) : 0;
      const sceneExact = sqActive && !entityMismatch ? exactSignalFromNormalized(doc, sq, sqWords) : 0;
      const sceneNgram = sqActive && !entityMismatch ? charNgramSignal(sqGrams, dGrams) : 0;
      const sceneId = sqActive && !entityMismatch ? identitySignal(sqEntities, row.text, entities) : 0;
      const sceneStrong = sqActive && !entityMismatch && (sceneExact >= 0.34 || sceneNgram >= 0.28 || sceneId > 0);
      const sceneBonus = sqActive && !entityMismatch ? sWeight * (0.45 * sceneExact + 0.35 * sceneNgram + 0.35 * sceneId) : 0;
      const strongLexical = exactVal > 0 || ngramVal >= 0.22 || bm25Val >= 0.6;
      const directQueryMatch = !q || exactVal > 0 || ngramVal >= 0.22 || bm25Val >= 0.6 || identityVal > 0 || semanticVal >= 0.35;
      const relevant = !q || (!entityMismatch && (identityVal > 0 || linkedVal > 0 || semanticVal > 0 || strongLexical || sceneStrong));
      const anchorVal = relevant ? (row.family === 'state' ? (directQueryMatch ? 1.0 : 0.45) : ((array(row.evidenceKeys).length || row.evidence) ? 0.75 : 0.4)) : 0;
      const baseScore = (q ? scorePrecomputed(doc, dGrams, q, qWords, qScoreGrams) : 0) + (row.family === 'state' && relevant && directQueryMatch ? 0.35 : 0) + 0.5 * identityVal + 0.5 * linkedVal + 0.5 * linkedCausal + sceneBonus + 4 * semanticVal;
      const decaySignal = (storyClock && relevant && !entityMismatch && (baseScore > 0 || !q)) ? computeStoryClockDecay(row.turn, storyClock) : 0;
      const rawScore = entityMismatch ? baseScore * 0.15 : (baseScore + selectDecayWeight * decaySignal);
      return {
        ...row,
        score: rawScore,
        signals: { bm25: bm25Val, charNgram: ngramVal, exact: exactVal, anchor: anchorVal, identity: identityVal, linked: linkedVal, linkedCausal, scene: sceneBonus, semantic: semanticVal, ...(storyClock ? { storyClockDecay: decaySignal } : {}), directQueryMatch, relevant, entityMismatch }
      };
    });

    const candidates = q ? sparseRrfFusion(scoredCandidates, ['bm25', 'charNgram', 'exact', 'anchor', 'identity', 'linked', 'semantic'], 60, 0.20) : scoredCandidates;
    candidates.sort((a, b) => Number(!b.signals.entityMismatch) - Number(!a.signals.entityMismatch) || b.score - a.score || Number(b.turn || 0) - Number(a.turn || 0) || a.id.localeCompare(b.id));

    const selected = [], seen = new Set(), textSeen = new Set(), evidenceSeen = new Map(), contextLensGroups = new Set();
    const suppressedEvidenceDuplicates = new Set(), stateEntityCounts = new Map();
    let usedCharacters = 0, effectiveItems = 0, lastAddedWeight = 0;
    const costOf = row => (row.promptText || row.text).length + Math.max(32,
      `[${labels[row.axis]} · ${row.family}${row.turn ? ' · T' + row.turn : ''}${row.stateStatus === 'last_known' ? ' · last_known' : ''}] `.length + 1);
    const add = row => {
      const cost = costOf(row), identity = row.text.normalize('NFKC').trim();
      const entitySlotKey = row.family === 'state' && row.entityGroupKey ? row.entityGroupKey : '';
      const priorEntityCount = entitySlotKey ? (stateEntityCounts.get(entitySlotKey) || 0) : 0;
      const itemWeight = entitySlotKey && priorEntityCount >= 1 ? 0.35 : 1;
      if (seen.has(row.id) || textSeen.has(identity)
        || effectiveItems + itemWeight > maxItems + 1e-6 || selected.length >= maxItems * 2
        || usedCharacters + cost > maxCharacters) return false;
      // Keep scene continuity, but one weak note per lens/person is enough.
      // Question matches retain the full lens reservation and are ranked first.
      const contextOnly = row.family === 'lens' && row.lensItem?.floorPassed === false;
      const contextGroup = contextOnly ? JSON.stringify([row.lensItem.lensId, row.lensItem.groupKey || row.lensItem.people]) : null;
      if (contextOnly && contextLensGroups.has(contextGroup)) return false;
      if (!['history','detail'].includes(plan?.intent) && array(row.evidenceKeys).length) {
        const fact = normalize(row.factText || row.promptText || row.text).trim();
        if (selected.some(previous => array(previous.evidenceKeys).some(key => row.evidenceKeys.includes(key))
          && normalize(previous.factText || previous.promptText || previous.text).trim() === fact)) {
          suppressedEvidenceDuplicates.add(row.id); return false;
        }
      }
      // Current-state answers can avoid repeating the same source assertion.
      // History and detail answers retain source statements, even if State used them.
      if (plan?.intent === 'current' && array(row.evidenceKeys).length && row.evidenceKeys.every(key => evidenceSeen.has(key) && evidenceSeen.get(key) !== row.family)) {
        suppressedEvidenceDuplicates.add(row.id); return false;
      }
      seen.add(row.id); textSeen.add(identity); selected.push(row); usedCharacters += cost;
      effectiveItems += itemWeight; lastAddedWeight = itemWeight;
      if (entitySlotKey) stateEntityCounts.set(entitySlotKey, priorEntityCount + 1);
      if (contextOnly) contextLensGroups.add(contextGroup);
      for (const key of array(row.evidenceKeys)) evidenceSeen.set(key, row.family);
      return true;
    };

    const familyAllocation = {};
    const groups = plan ? [{ key: 'lens', weight: plan.lensSharePercent, items: Math.round(maxItems * plan.lensSharePercent / 100) },
      { key: 'evidence', weight: 100 - plan.lensSharePercent, items: maxItems - Math.round(maxItems * plan.lensSharePercent / 100) }] : [];
    // State holds the present, so the State fields that bear on the request lead every intent. The
    // intent only orders the records (canonical, Micro) that explain the past. A history or detail
    // question still keeps room for those records: State then leads with a third of the evidence share.
    const evidenceItems = groups.find(group => group.key === 'evidence')?.items || maxItems;
    const stateShare = Number(plan?.stateShareOfEvidence) > 0
      ? Number(plan.stateShareOfEvidence)
      : (['history', 'detail'].includes(plan?.intent) ? 0.18 : plan?.intent === 'current' ? 0.50 : 0.28);
    const stateLeadLimit = plan ? Math.max(1, Math.round(evidenceItems * stateShare)) : evidenceItems;
    const leadingState = new Set();
    let leadingStateWeight = 0;
    const leadingEntityCounts = new Map();
    for (const row of candidates
      .filter(row => row.family === 'state' && !row.signals.entityMismatch && (!q || (row.signals.relevant && (row.signals.directQueryMatch || row.stateGroup === 'constraint'))))
      .sort((a, b) => ((b.stateGroup === 'constraint' ? 0.15 : 0) + b.score) - ((a.stateGroup === 'constraint' ? 0.15 : 0) + a.score))) {
      const entitySlotKey = row.entityGroupKey || '';
      const priorCount = entitySlotKey ? (leadingEntityCounts.get(entitySlotKey) || 0) : 0;
      const w = entitySlotKey && priorCount >= 1 ? 0.35 : 1;
      if (leadingStateWeight + w > stateLeadLimit + 1e-6) continue;
      leadingState.add(row.id);
      row.leadingState = true;
      leadingStateWeight += w;
      if (entitySlotKey) leadingEntityCounts.set(entitySlotKey, priorCount + 1);
    }
    const tier = row => row.family !== 'state' ? 1 : leadingState.has(row.id) ? 0 : 2;
    const ordered = plan ? candidates.slice().sort((a, b) => {
      const rank = row => row.family === 'lens' ? -1 : plan.order.indexOf(row.family);
      if (a.family === 'lens' || b.family === 'lens') return rank(a) - rank(b)
        || Number(a.signals.entityMismatch) - Number(b.signals.entityMismatch)
        || Number(a.lensItem?.floorPassed === false) - Number(b.lensItem?.floorPassed === false) || b.score - a.score;
      return Number(a.signals.entityMismatch) - Number(b.signals.entityMismatch)
        || tier(a) - tier(b)
        || (plan.intent === 'mixed' ? b.score - a.score || rank(a) - rank(b) : rank(a) - rank(b) || b.score - a.score);
    }) : candidates;
    for (const group of groups) {
        const targetCharacters = Math.floor(maxCharacters * group.weight / 100);
        const stateCharCap = group.key === 'evidence' ? Math.floor(targetCharacters * Math.min(0.65, stateShare + 0.10)) : Infinity;
        let used = 0, count = 0, stateUsedChars = 0, stateUsedCount = 0;
        for (const row of ordered.filter(row => (row.family === 'lens') === (group.key === 'lens'))) {
          if (count >= group.items) break;
          if (q && row.signals.entityMismatch) continue;
          if (q && !row.signals.relevant && !(row.family === 'lens' && row.lensItem?.floorPassed !== false)) continue;
          const cost = costOf(row);
          if (group.key === 'evidence' && row.family === 'state' && (stateUsedCount >= stateLeadLimit + 1e-6 || stateUsedChars + cost > stateCharCap)) continue;
          if (used + cost <= targetCharacters && add(row)) {
            used += cost; count += lastAddedWeight;
            if (group.key === 'evidence' && row.family === 'state') { stateUsedChars += cost; stateUsedCount += lastAddedWeight; }
          }
        }
        familyAllocation[group.key] = { weight: group.weight, targetCharacters, targetItems: group.items, reservedItems: count };
    }
    // Axis floors consume shared capacity after the requested family reservations.
    // Without a family policy, retain HAYAKU's explicit axis floor pass.
    // Per-axis budget prevents a verbose first axis consuming every other floor.
    const floorBudget = Math.floor(maxCharacters / axes.length), floorUsed = Object.fromEntries(axes.map(axis => [axis, 0]));
    const hasAnyRelevantSelected = selected.some(row => row.signals?.relevant);
    for (let n = 0; n < minimumPerAxis; n++) for (const axis of axes) {
      if (selected.filter(row => row.axis === axis).length > n) continue;
      const ranked = candidates.filter(row => row.axis === axis && !seen.has(row.id))
        .sort((a, b) => Number(!b.signals.entityMismatch) - Number(!a.signals.entityMismatch)
          || Number(b.signals.relevant) - Number(a.signals.relevant)
          || (a.signals.relevant && b.signals.relevant
            ? (b.score - a.score || (plan?.intent !== 'current' ? Number(b.family !== 'state') - Number(a.family !== 'state') : 0))
            : (Number(b.family === 'state') - Number(a.family === 'state') || b.score - a.score)));
      const top = ranked[0];
      if (!top) continue;
      if (q && n >= 1 && hasAnyRelevantSelected && !top.signals.relevant) continue;
      if (q && plan?.peerStateActive && selected.length > 0 && !top.signals.relevant) continue;
      for (const row of ranked) {
        if (q && plan?.peerStateActive && selected.length > 0 && !row.signals.relevant) continue;
        if (floorUsed[axis] + costOf(row) <= floorBudget && add(row)) {
          if (q && !row.signals.relevant) row.axisFloorFiller = true;
          floorUsed[axis] += costOf(row);
          break;
        }
      }
    }
    const spilloverRank = row => (row.family === 'canonical' || row.family === 'micro') ? 0 : row.family === 'state' ? 1 : 2;
    const spillover = ordered.slice().sort((a, b) => spilloverRank(a) - spilloverRank(b) || b.score - a.score);
    for (const row of spillover) {
      if (plan?.peerStateActive && row.family === 'state' && selected.some(r => r.family === 'canonical' || r.family === 'micro')) continue;
      if (!q ? (row.family === 'state' || row.family === 'lens' || row.score > 0) : (row.signals.relevant && !row.signals.entityMismatch)) add(row);
    }
    const selectedCanonicalKeys = new Set(selected.flatMap(row => array(row.evidenceKeys)));
    const renderedContextPairs = new Set();
    const renderedNeighborKeys = new Set();
    const clipCausalSnippet = (value, limit = 100) => {
      const compact = String(value || '').replace(/\s+/g, ' ').trim();
      return compact.length <= limit ? compact : compact.slice(0, Math.max(12, limit - 1)).trimEnd() + '…';
    };
    let remainingCausalBudget = Math.max(0, maxCharacters - usedCharacters);
    for (let i = 0; i < selected.length && remainingCausalBudget >= 24; i++) {
      const row = selected[i];
      if (row.family !== 'canonical' || !Array.isArray(row.linkedNeighbors) || !row.linkedNeighbors.length) continue;
      const selfKey = String(row.evidenceKeys?.[0] || row.id);
      const causeParts = [], effectParts = [], stagedKeys = [], stagedPairs = [];
      for (const neighbor of row.linkedNeighbors) {
        const nbKey = String(neighbor?.key || '');
        const nbText = clipCausalSnippet(neighbor?.text, 100);
        if (!nbKey || !nbText || selectedCanonicalKeys.has(nbKey) || renderedNeighborKeys.has(nbKey)) continue;
        const pairKey = [selfKey, nbKey].sort().join('<->');
        if (renderedContextPairs.has(pairKey)) continue;
        if (neighbor.relation === 'cause' && causeParts.length < 1) {
          causeParts.push(nbText); stagedKeys.push(nbKey); stagedPairs.push(pairKey);
        } else if (neighbor.relation === 'effect' && effectParts.length < 1) {
          effectParts.push(nbText); stagedKeys.push(nbKey); stagedPairs.push(pairKey);
        }
      }
      const chunks = [];
      if (causeParts.length) chunks.push(`원인·맥락: ${causeParts.join('; ')}`);
      if (effectParts.length) chunks.push(`연계 변화: ${effectParts.join('; ')}`);
      if (!chunks.length) continue;
      const suffix = ` (${chunks.join(' / ')})`;
      if (suffix.length > remainingCausalBudget) continue;
      const baseFact = row.factText || row.text;
      const basePrompt = row.promptText || row.text;
      selected[i] = { ...row, factText: baseFact, promptText: basePrompt + suffix };
      usedCharacters += suffix.length;
      remainingCausalBudget -= suffix.length;
      stagedKeys.forEach(k => renderedNeighborKeys.add(k));
      stagedPairs.forEach(p => renderedContextPairs.add(p));
    }
    for (const [family, allocation] of Object.entries(familyAllocation)) {
      const chosen = selected.filter(row => family === 'evidence' ? row.family !== 'lens' : row.family === family);
      allocation.selected = chosen.length;
      allocation.usedCharacters = chosen.reduce((sum, row) => sum + costOf(row), 0);
    }

    const coverage = Object.fromEntries(axes.map(axis => {
      const available = candidates.filter(row => row.axis === axis).length, chosen = selected.filter(row => row.axis === axis).length;
      return [axis, { available, selected: chosen, minimum: Math.min(minimumPerAxis, available),
        reason: !available ? 'no_verified_data' : chosen < Math.min(minimumPerAxis, available) ? 'budget_limited' : 'covered' }];
    }));

    return { schema: 'libra.state_recall_selection.v1', engine: 'state_first', items: selected, coverage,
      budget: { maxCharacters, usedCharacters, maxItems, familyAllocation, suppressedEvidenceDuplicates: suppressedEvidenceDuplicates.size }, graphBuilds: 0 };
  };

  return Object.freeze({
    axes, labels, allocationPlan, tokens, charNgrams, exactSignal, charNgramSignal, bm25Score, score,
    termFrequency, queryTerms, buildCorpus, bm25fScore, entityTable, mentionedEntities, identitySignal, classifyAxis, rankMicroTurns,
    sparseRrfFusion, extractCanonicalSearchMetadata, upgradeCanonicalManifestSearchMetadata,
    axisFor, stateRows, rankCatalog, select, fuseRankedLists, computeStoryClockDecay, isStaleTransientHook
  });
};
