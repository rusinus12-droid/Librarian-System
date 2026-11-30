# GRADIA Historical Changelog (v0.2.0 – v0.25.27)

\	ext
/*
 * Serial Gradation Agents for RP v0.23.3
 *
 * A RisuAI API v3 plugin that turns the old RE Companion V2 current-turn
 * Shadow Act/AIDE staging idea into the Serial Gradation Agents for RP
 * drafting and post-response editing pipeline.
 *
 * v0.2.0 adds model preset routing and afterRequest post-processing.
 * v0.12.3 adds request-scoped draft lineage locking, prior-turn regression detection,
 * isolated lineage recovery retries, and authoritative field-first draft parsing.
 * v0.12.23 aligns the plugin more closely with RisuAI API v3 runtime behavior:
 * same-request retries reuse one completed GRADIA injection, legacy arguments are cached,
 * replacer permission is verified explicitly, bridge tokens move to local-only storage,
 * GUI initialization is deferred, and host iframe selection uses exact document ownership.
 * v0.13.2 exposes independent AI connection selection for all four base stages in
 * Easy Settings while preserving the existing per-stage preset routing and fallback.
 *
 * v0.13.1 adds strict module-lore selection: only explicitly selected active modules are
 * traversed for GRADIA private context. It also expands read-only CBS/Lua-state
 * interpretation for lorebooks without executing persistent state-changing macros.
 *
 * v0.14.0 fuses the former User DLC and World Additional agents into one optional User
 * Intent AIDE. Its design can be rebuilt through a chat-scoped OOC conversation while
 * keeping world-expansion material non-canon until the visible response adopts it.
 *
 * v0.14.1 gives the User Intent OOC conversation its own independently selectable AI
 * connection, separate from the User Intent AIDE that runs before SHADOW ACT.
 *
 * v0.14.2 redesigns the module-lore selector as a balanced responsive card grid so module
 * names, metadata, and descriptions use the available width without narrow-column wrapping.
 *
 * v0.14.3 moves each stage's recent-result panel into a full-width responsive row and gives
 * its inner values a wrapping grid, preventing it from overlapping stage controls.
 *
 * v0.14.4 removes the redundant GRADIA brand block from the left sidebar and makes only
 * the navigation region scroll, keeping the plugin status card visible.
 *
 * v0.16.0 rebuilds User Intent OOC as a real chat flow inspired by LIBRA Story Writer OOC:
 * immediate user-message rendering, Enter-to-send, natural-language replies, independent
 * structured intent compilation, resilient partial success, and visible conversation status.
 * v0.16.1 scopes OOC-derived User Intent guidance to SHADOW ACT only. It also normalizes
 * older manual agreements to persistent scope and repairs malformed world-material fields.
 * v0.17.0 replaces the Writer/User Intent control hierarchy with a target-selectable
 * Creative Direction OOC that edits the built-in guidance of any of the four base stages.
 * v0.17.1 removes the non-functional full mode and migrates legacy full values to normal.
 * v0.17.2 gives every Creative Direction OOC target its own scope explanation, valid
 * example instruction, input hint, and example-aware coaching/compilation safeguards.
 * v0.17.3 starts each target OOC explicitly from an OOC Start button, after which the
 * selected stage introduces its role and shows its own example before user input begins.
 * v0.17.4 makes all four persisted creative directions visible together in the OOC
 * screen, including their full stored text and explicit saved/empty state.
 * v0.18.0 separates OOC conversation from creative-direction generation. Conversation
 * no longer saves automatically; the user explicitly compiles and stores an agreement
 * with a dedicated button. It also fixes stale busy state after intermediate GUI renders.
 * v0.18.1 makes every OOC strictly subordinate to its selected stage. Broad user intent
 * is translated into that stage's responsibilities without allocating work to other AIDEs.
 * v0.18.2 adds an explicit transformation contract for each target so the same broad
 * intent becomes current-turn interaction, character logic, world context, or plot motion.
 * v0.18.3 matches Flashback Memory's live-container resolution and transparent document
 * canvas. The host chat remains visible through a light dim layer instead of being replaced
 * by an opaque dark fullscreen surface in PocketRisu/WebView runtimes.
 * v0.18.4 keeps the selected speed/quality profile when independent settings such as AI
 * connections, OOC guidance, prompts, providers, or module lore are edited. Only direct
 * edits to profile-managed execution and context values switch the profile to custom.
 * v0.19.0 makes analysis-before-writing mandatory for SHADOW ACT and all three AIDEs.
 * Legacy single-call stage settings are migrated, empty analysis JSON is retried once,
 * and analysis/rewrite failures remain visible failures instead of silently falling back
 * to a successful-looking plain-text single call.
 * v0.19.1 prevents Ollama context starvation before requests, sends an explicit
 * think:false on no-thinking retries, and keeps the current same-turn draft inside
 * the retained end of fitted AIDE prompts.
 * v0.20.0 adds an independent target-length selector to Easy Settings. Length
 * choices also size draft handoff and final-injection limits without clearing the
 * selected speed/quality profile.
 * v0.21.0 adds a top-level Input Writing Assistant with user, present-NPC,
 * offscreen-faction, and random modes. It can feed the full draft pipeline or run
 * alone, while Information Transfer independently controls whether private analysis
 * material accompanies the final draft to the main response model.
 * v0.21.1 places the Input Writing Assistant's independent LLM profile selector
 * directly inside its Easy Settings section and separates the four draft-stage
 * profile controls below it.
 * v0.21.2 changes input assistance from source-preserving expansion to semantic
 * reconstruction. It keeps explicit intent and commitments while allowing full
 * rephrasing and reordering, and retries once when a model merely repeats the source.
 * v0.21.3 gives the Input Writing Assistant an independent three-turn default,
 * selectable 300/500/800/1000/omakase reconstruction targets, and visible trace
 * metadata confirming which RisuAI persona, character, and lore references were used.
 * v0.21.4 exposes Information Transfer in Easy Settings and adds a dedicated,
 * directly accessible desktop/mobile sidebar page for its delivery scope.
 * v0.21.5 automatically bypasses Input Writing Assistance when the current U
 * already exists as the latest stored user turn, covering reroll and rollback
 * generation without reconstructing the same user input a second time.
 * v0.21.6 changes lore activation to current-input-first retrieval. Recent
 * conversation can only continue lore that was active in the preceding run,
 * while always-active and recursive lore retain their documented behavior.
 * v0.21.7 directs the downstream main response model to use the GRADIA draft
 * as a same-scene seed and integrate relevant established context without
 * exposing or naming its source.
 * v0.21.8 unifies each draft stage's user creative instruction, migrates the
 * legacy direction addendum into it, and applies the same stage-scoped policy
 * to both mandatory analysis and draft writing. Creative Direction OOC now
 * compiles paired analysis criteria and observable draft behavior.
 * v0.21.9 repairs invalid model-generated JSON string escapes during structured
 * parsing and retries Creative Direction OOC compilation once with a stricter
 * raw-JSON contract before reporting a generation or save failure.
 * v0.21.10 preserves open disclosure panels, scroll positions, focused controls,
 * and text selections across settings GUI rerenders, so editing Expert Settings
 * no longer collapses the page around the changed control.
 * v0.21.11 promotes the immediately preceding completed U+A turn to a dedicated
 * Input Writing Assistant continuity anchor. Older recent turns and lore remain
 * secondary references, preventing reconstructed input from resetting the scene.
 * v0.21.12 locks the original input's actor, target, action, and explicit entity
 * anchors during reconstruction. Blank input, *says nothing*, and explicit scene
 * continuation cues now generate a context-grounded next input from recent turns.
 * v0.21.13 replaces the obsolete 1200-token analysis limit with stage-sized
 * budgets up to 4096 tokens, uses native Ollama JSON output for mandatory
 * analysis, and makes invalid-JSON retries request a bounded compact contract.
 * v0.21.14 makes the final RP draft the dominant downstream artifact. It blocks
 * stale fallback analysis from final transfer, adds visible-scene and current-run
 * hard anchors, preserves stage-scoped creative constraints, and validates
 * actor/action/target continuity before same-scene expansion.
 * v0.21.15 restores the concise draft-preserving handoff philosophy of v0.12.23
 * while retaining current-run safety. At least 80% of final injection capacity is
 * reserved for the draft, and the downstream model is asked to polish lightly,
 * repairing or developing only what the supplied evidence actually requires.
 * v0.21.16 describes continuity evidence by authority and availability rather
 * than naming specific memory plugins. Every stage now treats all relevant context
 * already supplied for the current request as evidence without assuming its source.
 * v0.21.17 removes integration-awareness and fourth-wall wording from narrative
 * drafting and finalization prompts. Context is described only as established scene,
 * character, setting, recent-event, and continuity information.
 * v0.21.18 intercepts blank-send continuation requests at beforeRequest when RisuAI
 * bypasses editinput. It reconstructs the input once, rewrites the outbound user turn,
 * and safely mirrors the replacement into the visible current chat when possible.
 * v0.21.19 detects RisuAI's blank-send placeholder from the actual outbound request
 * before consulting optional chat-index APIs. Host chat access is now used only to
 * enrich continuity and mirror the rewritten turn, so API exposure differences cannot
 * prevent the request itself from being intercepted.
 * v0.21.20 retires the unreliable beforeRequest blank-input interception path.
 * A dedicated chat-menu action now creates a continuation input first and then sends
 * that completed text through RisuAI's official sendChat API.
 * v0.21.21 adds a real send-cancel control to the continuation status panel.
 * Cancellation remains available while the input is being generated and during a
 * short pre-send grace period, and it prevents sendChat from being called.
 * v0.21.22 separates the latest visible endpoint and compact physical-state ledger
 * from private memory packets, validates generated continuation inputs against that
 * terminal state, and prevents visible planning/thought blocks in the final response.
 * v0.21.23 captures the exact latest completed response for the continuation button,
 * preventing a not-yet-persisted chat snapshot from selecting the preceding scene.
 * Terminal lifecycle facts and mandatory validator checks now block completed-action
 * replay and ended-contact revival instead of trusting a bare boolean verdict.
 * v0.21.24 preserves foreign post-processing payloads in the host chat while removing
 * LBDATA/lb-lazy blocks only from GRADIA's private recent-chat reading copies.
 * v0.21.25 removes all foreign-module-specific packet parsing, state extraction,
 * prompt classification, and transport diagnostics. Scene continuity now comes only
 * from visible recent-chat prose; outbound source messages remain generically
 * byte-for-byte preserved without inspecting another module's data format.
 * v0.21.26 fixes the continuation send-cancel panel for RisuAI's document-scoped
 * SafeElement event bridge. Only clicks inside the current cancel button are
 * accepted, and each panel replacement removes its previous listener so stale
 * handlers cannot cancel later continuation requests.
 * v0.21.27 rejects Input Writing Assistant results that stop on a provider
 * length limit, end mid-sentence, or fall drastically below the selected target.
 * One no-thinking retry receives a larger output budget; a second incomplete
 * result fails closed instead of being sent into the draft pipeline.
 * v0.21.28 makes the easy speed/quality profiles materially different. Profiles
 * now scale each stage's analysis token budget and analysis depth while the
 * separate pipeline mode remains responsible for which stages and calls run.
 * Applying a profile no longer resets the selected pipeline mode, and the easy
 * settings cards show their actual context and analysis differences.
 * v0.21.29 shows the same chat-panel work guidance for ordinary user inputs.
 * The panel follows input reconstruction, per-stage analysis and draft work,
 * final response generation, completion, bypass, and failure without exposing
 * a false cancel control after a normal message has already been sent.
 * v0.21.30 ports Hayaku's strengthened weighted-Jaccard retrieval principles
 * into GRADIA's active-lore reader. Long lore is now split into Markdown-aware
 * sections and ranked against the current input before character/persona context
 * packing, with fuzzy token, character n-gram, structural synopsis, and Hangul
 * loanword romanization support for matches such as 루미나 ↔ LUMINA. A strong
 * current-input match can also promote the containing lore prompt for this turn,
 * while forced deactivation, exclusion keys, and selective conditions remain intact.
 * v0.21.31 adds request-local scene, cast, and event attribution ledgers shared by
 * input reconstruction and all draft stages. Explicit scene boundaries demote the
 * previous turn to completed history, and a deterministic guard rejects attempts
 * to transfer that history to newly introduced people. Lore section ranking now
 * combines weighted Jaccard, BM25F-style sparse scoring, and exact entity anchors;
 * inactive lore promotion requires explicit identity evidence. Input target length
 * is a soft preference so valid concise results no longer retry into padded fiction.
 * v0.21.32 makes the original current input authoritative from lore activation
 * onward, merges Korean/English loanword aliases such as 루미나 and LUMINA for
 * scene-cast detection, and excludes asset/command/catalog metadata from participant
 * ledgers. The ledger is injected once, unsupported cross-scene information routes
 * are rejected, and repeated recent-response/RAG material is compacted before model
 * context fitting.
 * v0.21.33 locks both ordinary input reconstruction and explicit continuation to the
 * exact terminal state of the immediate previous completed turn unless the current
 * input explicitly changes time or location. Live response selection rejects stale
 * runtime snapshots already found earlier in stored history, and every locked
 * candidate passes the same post-generation physical-continuity validator.
 * v0.21.34 adds an optional pre-send input review. The original and reconstructed
 * inputs are shown side by side, either version can be selected, and the generated
 * version can be regenerated without leaving the review. Expert Settings chooses
 * between this confirmation flow and the legacy immediate-send behavior. Each side
 * can be translated to English for review or delivery, and an independent expert
 * option automatically translates every reconstructed result before delivery.
 * v0.21.35 moves the input review controls into a dedicated, always-visible
 * "전송 및 확인" card at the top of Input Assist Expert Settings so the review mode
 * and automatic English translation options are no longer buried among generation
 * controls.
 * v0.21.36 keeps the configured recent-N-turn window while separating its authority:
 * only the immediately previous completed U+A turn is supplied as raw scene
 * continuity. Older N-1 turns are reduced to durable relationship, agreement,
 * knowledge, boundary, identity, obligation, and unresolved-goal facts. Their
 * historical locations, physical arrangements, and completed scene actions are no
 * longer supplied as reusable current-scene prose.
 * v0.21.37 routes failed input reconstruction through the same delivery policy as a
 * successful result. The original-input fallback is automatically translated when
 * requested and is held for the side-by-side confirmation dialog when review mode
 * is enabled instead of being sent immediately.
 * v0.21.38 removes third-party product attribution from the Input Assist settings
 * description so acknowledgements can remain on the separate introduction page.
 * v0.21.39 keeps the Input Assist sidebar label on one balanced line in narrow
 * desktop sidebars without changing the mobile horizontal navigation behavior.
 * v0.21.40 renders creative-instruction saved-count indicators as compact,
 * non-wrapping capsules instead of stretched multi-line pills.
 * v0.21.41 redesigns the Easy Settings summary footer with a stable action column,
 * full-width non-wrapping buttons, and a separate readable AI-profile line.
 * v0.21.42 removes the LLM continuity validator as a blocking Input Assist gate.
 * Immediate-turn priority remains in the reconstruction prompt, while generated
 * candidates proceed to the optional user confirmation instead of failing on a
 * second model's interpretation of scene continuity.
 * v0.21.43 makes the immediate previous completed turn the sole current-scene
 * authority for both ordinary input reconstruction and explicit continuation.
 * Older N-1 turns and lore remain background-only, ambiguous transient narration
 * is no longer promoted as a durable fact, and terminal evidence is placed last.
 * v0.21.44 removes protected-anchor and event-attribution validation as blocking
 * Input Assist gates. Their diagnostics remain visible for debugging, but a complete,
 * changed reconstruction now proceeds instead of falling back to the original input.
 * v0.21.45 simplifies Input Assist around one authoritative generation packet:
 * current intent, background-only canon, the immediate completed turn, and its
 * terminal state. Protected-anchor and event-ledger diagnostics are removed from
 * runtime generation, while technical completeness and vague-cue retries remain.
 * v0.22.0 keeps SHADOW ACT as the analysis-first full-draft author and converts the
 * three downstream AIDEs into serial paragraph-patch editors. Each AIDE analyzes the
 * latest same-run draft and returns only structural replace/insert/delete operations;
 * GRADIA applies them locally before handing the revised draft to the next AIDE.
 * Draft regeneration falls from four full outputs to one, while adaptive Ollama
 * token-per-character calibration avoids discarding most of a usable context window.
 * v0.22.1 fixes both ordinary Input Assist reconstruction and GRADIA continuation to
 * one immediate completed U+A turn. Older recent turns and their derived durable-fact
 * summaries are no longer collected, searched, or sent to the Input Assist model;
 * its former recent-turn setting is removed from Easy and Expert Settings.
 * v0.22.2 makes the expanded-message side of Input Assist confirmation directly
 * editable. Sending and manual translation use the current editor value, edits
 * invalidate stale translations, and regeneration deliberately replaces the editor.
 * v0.22.3 reduces ordinary Input Assist and explicit GRADIA continuation to the same
 * terminal-first path. Only the visible tail of the immediately preceding assistant
 * response is allowed to define the live scene; the preceding user request, earlier
 * portions of a long response, and older turns are excluded from generation context.
 * Character, persona, and activated lore remain bounded consistency references, and
 * Input Assist performs one generation call without an automatic corrective rewrite.
 * v0.22.4 extends the same terminal-first contract to the fixed draft pipeline. SHADOW
 * ACT and all three AIDEs use the final visible 2,400 characters of the immediately
 * preceding assistant response as the live scene, while relevant Hypa summaries form
 * one shared read-only long-term continuity packet for history, relationships,
 * knowledge, promises, and unresolved consequences. Historical memory cannot relocate,
 * restage, or replay the terminal scene.
 * v0.22.5 makes the exact pre-assist user input the sole semantic authority for actor,
 * target, action, modality, and completion state. Input Assist prose is retained only as
 * a subordinate wording candidate, and every drafting path must discard candidate
 * clauses that conflict with the original instead of blending the two instructions.
 * v0.22.6 limits that original-fidelity contract to Input Assist generation itself.
 * Once RisuAI submits the reconstructed text, that submitted text becomes the sole
 * current user input for SHADOW ACT, every AIDE, lore retrieval, lineage, expansion
 * mode, and finalization. The superseded pre-assist text remains diagnostic history
 * only and is never injected downstream as a competing instruction.
 * v0.22.7 converts the requested draft-length range into a SHADOW ACT working
 * target and minimum count of distinct scene beats. The analysis call must plan
 * those beats before drafting, and the writing call realizes them inside the same
 * scene without padding or advancing into a sequel. The full-draft JSON contract
 * now carries the prose once instead of duplicating it in response_draft and
 * draft.rp_text.
 * v0.22.8 ports LIBRA Alpha's Story Author / Director responsibility split into
 * SHADOW ACT's existing private analysis call without adding another agent or LLM
 * request. Story Author planning owns scene purpose, tension, causally ordered
 * beats, open questions, payoff candidates, and do-not-resolve boundaries; the
 * Director brief translates that meaning into required outcomes, forbidden moves,
 * continuity locks, staging, dialogue rhythm, and an open ending. Both plans are
 * realized in the SHADOW ACT draft, shown in execution results, and passed to the
 * three serial AIDEs as read-only current-run design constraints. They are never
 * persisted as a competing long-term story database or separately re-injected
 * after the final draft.
 * v0.22.9 makes request-scoped no-thinking analysis effective across every
 * provider family, including OpenAI-compatible LLM Gateway routes. Mandatory
 * analysis now sends the gateway's explicit reasoning-off field and retries
 * malformed or truncated JSON with a larger visible-output allowance, so
 * hidden reasoning cannot consume nearly the entire analysis completion.
 * v0.23.0 divides the serial draft workflow into two explicit multi-pipeline
 * modes. Lightweight mode lets SHADOW ACT and every AIDE perform their own
 * scene judgment and writing in one model call without requiring a separate
 * analysis artifact. Heavyweight mode runs a dedicated structured analysis
 * call followed by a SHADOW full-draft call or an AIDE serial-patch call for
 * every active stage. Stage count, speed/quality profile, provider selection, creative
 * direction, lore retrieval, and final information transfer remain independent.
 * v0.23.1 hardens provider interoperability without changing credential exposure
 * behavior. Provider stop reasons now survive normal and streamed responses; native
 * JSON modes are applied where supported; unsupported native JSON and thinking
 * controls retry without the rejected field. Gemini 3 and 2.5 Pro use compatible
 * thinking controls, Vertex Flex headers are honored, service tiers are restricted
 * to explicit support, connection tests avoid tiny reasoning-starved completions,
 * model-list caches distinguish credentials, response bodies are consumed once,
 * and namespaced GPT model IDs receive the correct completion-token field.
 * v0.23.2 adds first-class current-model compatibility. GPT-5.6 model IDs and
 * xhigh/max reasoning work through Chat Completions and Responses; Gemini 3.5/3.6
 * use minimal-to-high thinking levels while deprecated sampling fields are removed;
 * Claude Opus 5 supports the full effort ladder and its thinking constraints; and
 * Kimi K3 gains a direct Moonshot provider with its always-on low/high/max reasoning
 * contract. Official model catalogs and quick selections cover all four families.
 * v0.23.3 removes content-similarity rejection from the live draft path and
 * keeps only provider-level transport completeness handling. It adds one
 * bounded retry for transient provider failures and explicit output truncation,
 * makes context fitting reserve output tokens, and aligns fresh/recommended
 * settings with the lightweight balanced 3,000-5,000-character workflow.
 * v0.23.6 builds persona, character description, character/module lore retrieval,
 * actual-chat context, and long-term continuity once per completed input, then reuses
 * that request-scoped pack across SHADOW ACT, every serial AIDE, and the optional
 * response engine. Chat lore content is excluded because the current-chat lore area
 * can be a persistence surface for other plugins; enabled mode:child records remain
 * activation links to normal character lore. Debug exports now separate shared-context
 * construction, per-stage materialization, and model execution time.
 * v0.23.7 reconnects the three serial AIDEs to the paragraph-patch engine. Lightweight
 * mode performs domain analysis and structural edits in one call; heavyweight mode
 * performs a dedicated analysis call and then returns only evidence-grounded replace,
 * insert-before, insert-after, or delete operations. SHADOW ACT remains the sole full
 * draft author, while AIDEs may add genuinely new paragraphs only where their assigned
 * domain requires development inside the same scene.
 * v0.23.8 recognizes LM Studio-compatible response-format errors expressed as
 * "response_format.type must be json_schema or text" and retries structured AIDE
 * requests without the rejected native JSON field. Input Assist confirmation now
 * offers independent English, Korean, and Japanese translation views for both the original and
 * expanded message while preserving editable translated text for delivery.
 * v0.23.9 ports LIBRA World Manager's OFF/SOFT/DIRECT/EXPLICIT NSFW guidance
 * hierarchy into GRADIA. One shared setting reaches SHADOW ACT and all three AIDEs
 * in lightweight writing, heavyweight analysis, and serial patch execution.
 * v0.24.0 adds a user-selectable response-improvement instruction layer distilled
 * from LIBRA and HAG. It adds no analysis call, validation gate, or regeneration:
 * selected directives are compiled only into SHADOW ACT/AIDE writing and patch
 * prompts plus the final response handoff. Easy settings expose OFF/recommended/all,
 * while expert settings expose every stage-routed instruction independently.
 * v0.24.1 ports LIBRA's generated-language normalization principle into a fixed
 * Korean/English/Japanese draft-language contract shared by SHADOW ACT, every AIDE,
 * patch prose, and the final handoff. Input Assist review adds Japanese translation.
 * v0.24.2 automatically detects each stage model family independently from reasoning
 * settings and adds a small writing-only behavior adapter for GPT, Claude, Gemini/
 * Gemma, DeepSeek, GLM, and Kimi. It adds no call, analysis layer, or manual profile.
 * v0.24.3 moves response-improvement and NSFW controls into a unified Internal
 * Response Improvement page placed first in desktop and mobile navigation. The
 * underlying saved settings and prompt behavior remain backward-compatible.
 * v0.24.4 fixes thinking-only recovery for Ollama Cloud's OpenAI-compatible API.
 * Explicit OFF and recovery retries now use reasoning_effort=none, enabled effort
 * uses Ollama's supported levels, and omitThinkingField is honored for Kimi/GLM.
 * v0.24.5 makes the selected first-message text already present in the live RisuAI
 * request authoritative over an independently sampled fmIndex, with diagnostics.
 * v0.24.6 places Internal Response Improvement directly below Character Lorebook
 * Exclusions in both desktop and mobile navigation.
 * v0.24.7 makes the default lore selector scan recent user and assistant messages
 * like RisuAI, while the optional GRADIA extension adds current-input semantic
 * retrieval and direct terminal-scene entity promotion. One shared retrieval result
 * is then packed per stage with identity context protected ahead of generic lore.
 * v0.24.8 prevents RisuAI provider retries from re-running the full GRADIA pipeline.
 * Requests already carrying a GRADIA scene injection reuse it unchanged, and retry
 * fingerprints ignore that transient injection while blank-response fallback keeps
 * the completed draft cache alive.
 * v0.24.9 makes SHADOW ACT's reference selection authoritative for the current run.
 * Every AIDE reuses the exact persona, character, lore, and HypaV3 packet selected
 * once by SHADOW ACT, without stage-specific retrieval or repacking. A new HypaV3
 * page lists the current chat's records and persistently excludes checked records.
 * v0.24.10 replaces the wrapping HypaV3 exclusion count circle with a compact,
 * responsive horizontal status pill.
 * v0.24.11 adds a default RisuAI-selected lore mode. Main draft stages reuse only
 * lore content already present in the host request, apply GRADIA's private module
 * and character-exclusion filters, and share that exact set across all AIDEs.
 * Input Assist retains the RisuAI-style key matcher because it runs before the
 * host can build and select lore for a request.
 * v0.24.12 makes RisuAI's current HypaV3 selection authoritative as well. GRADIA
 * no longer ranks or backfills Hypa records; it privately removes user-excluded
 * records from the host-selected set and reuses the remainder across Writer,
 * SHADOW ACT, and every AIDE. The viewer is renamed HypaV3 Exclusions.
 * v0.24.13 separates Input Assist lore selection from the main draft pipeline.
 * Input Assist independently chooses RisuAI-style activation keys (default) or
 * GRADIA key-plus-scene-Jaccard selection, while the main pipeline can continue
 * reusing the lore already selected by RisuAI.
 * v0.24.14 keeps compact choice badges such as Independent and Extended on one
 * horizontal line while letting long card titles wrap into the remaining space.
 * v0.24.15 records non-model auxiliary skips separately so otherAx, memory,
 * translation, and similar host requests cannot erase the last narrative run's
 * draft, trace, timing, provider, or context diagnostics. Skips render as skips,
 * never failures, in recent-execution and debug summaries.
 * v0.24.16 reads the current RisuAI chat's Author's Note as a dedicated SHADOW
 * ACT directive. It ranks immediately below the submitted input, stays separate
 * from the shared lore packet, and reaches later AIDEs only through SHADOW's
 * resulting same-turn draft. Diagnostics record its source, size, hash, and route.
 * v0.24.17 makes the current-chat Author's Note independently switchable in
 * SHADOW ACT reference settings, enabled by default. The persisted switch gates
 * both analysis and drafting while preserving draft-only inheritance for AIDEs.
 * v0.24.18 removes obsolete per-AIDE reference controls and persistence. Character,
 * World, and Plot AIDE cards now show a read-only shared-candidate / stage-reranker notice,
 * matching the one-scan, stage-reranked execution path used by the pipeline.
 * v0.25.0 builds one structured, dynamically budgeted reference packet per run,
 * reuses its exact packed view across every drafting stage, removes secondary
 * fixed reference cuts, and treats the serial draft as a scene blueprint whose
 * supported commitments are preserved while its prose is freely synthesized.
 * v0.25.1 preserves long final drafts before auxiliary guidance, removes repeated
 * expansion-mode guidance, simplifies private response-engine sections, prioritizes
 * actionable late-stage analysis, and places the final overlay beside the live input.
 * v0.25.2 aligns lightweight and heavyweight prompts with their real execution
 * routes, gives lightweight SHADOW ACT an explicit private Story Author-to-Director
 * pass, validates only structural analysis/patch contracts, preserves prioritized
 * analysis fields during AIDE handoff, and refreshes OOC, GUI, debug, and test labels.
 * v0.25.3 fixes the easy-settings overview crash caused by an out-of-scope stage
 * definition reference and adds a runtime regression seam for its SHADOW defaults.
 * v0.25.4 creates one lossless compact reference transport per request, reuses
 * the exact same prefix across SHADOW ACT and every AIDE call, and enables safe
 * provider prompt caching with cache-hit diagnostics and compatibility fallback.
 * v0.25.5 compiles stage prompts from one shared specification, adds model-family
 * rendering and native structured-output contracts, and separates draft-guided
 * synthesis from preservation-only Risu engine finishing.
 * v0.25.6 restores selected resilience from the earlier 0.25.5 branch: protected
 * reference material is packed before optional material, context overflow repacks
 * the shared packet before trimming task prompts, and truncated JSON receives one
 * larger transport repair followed by a compact evidence-only analysis retry.
 * v0.25.7 replaces the settings surface with a persistent, responsive page shell,
 * one bottom save bar, saved-snapshot change tracking, legacy-route compatibility,
 * and on-demand lore and Hypa catalog loading with stale-response protection.
 * v0.25.8 adds a stage-aware lore reranker after the one-time activation/candidate pass.
 * SHADOW ACT, Character AIDE, World AIDE, and Plot AIDE now score the shared lore
 * candidate pool with different domain profiles and cut weak matches. v0.25.67 refines this so
 * the configured Top-K limits ordinary relevance-ranked lore only; force/always-active lore survives outside that slot budget. No extra LLM/provider call is added.
 * v0.25.9 embeds the supplied 35-skill context-adaptive writing pack and adds a local
 * stage Skill Router after lore reranking. Four baseline RP-quality skill descriptions stay
 * active as a compact floor; each SHADOW/AIDE stage then selects up to two full SKILL.md
 * procedures by default (hard maximum three) and at most one relevant child reference per
 * selected skill. Selection uses current input, terminal scene, current same-turn draft,
 * continuity state, and stage-domain affinity with no additional LLM/provider request.
 * v0.26.10 presents genre presets as concise cards with localized skill names and read-only detail dialogs; manual choices live in a separate fold.
 * v0.26.11 applies selected NSFW guidance to unsubmitted Novel/RP Input Writer candidates and connects the visible mode selector; final RisuAI requests stay unchanged.
 * v0.26.12 separates Novel/RP input proposal authority and synchronizes release provenance.
 * v0.26.14 makes memory owners optional in both modes, probes availability before capture,
 * and permits native Input Writer fallback only before accepting external evidence.
 * v0.26.13 restores user-controlled final-request NSFW forwarding and preserves mode-specific Input Writer authority.
 * v0.26.9 retires automatic Skill routing: users select procedures and child references per stage; basic quality rules always apply independently.
 * Genre recommendations are user-applied presets; complete compiled skill characters and the actual full request must fit without shrinking core draft sources.
 * v0.25.10 separates immutable source skills from GRADIA execution projections. A local
 * Skill Compiler now projects each selected skill by stage and phase: SHADOW gets full-draft
 * procedures, while Character/World/Plot AIDEs get analysis/local-patch procedures that cannot
 * seize other domains or regenerate the response. Execution results show the actual selected
 * skills. A dedicated Skill page adds source/compiled viewers, persistent user skills, per-stage
 * 0-200 reranker priorities with built-in defaults, and reset/edit/delete controls.
 * v0.25.11 adds two explicit SHADOW ACT first-draft realization modes. Classic preserves the
 * existing post-input continuation behavior. Input-inclusive mode may restage only user-authored
 * in-world actions, dialogue, and observable situation from the submitted input as part of the
 * opening scene, then continues into consequences without inventing extra user agency or turning
 * OOC/meta instructions into story prose. The mode is persisted, shown in Easy/SHADOW settings,
 * projected into lightweight and heavyweight analysis/writing prompts, and recorded in traces.
 * v0.25.12 completes native prompt-cache routing across OpenAI, Anthropic, Gemini API, and
 * Vertex Gemini. GPT-5.6 keeps explicit prefix breakpoints plus stable cache keys, Claude keeps
 * its block-level ephemeral cache marker, and Gemini/Vertex Gemini gain a bounded CachedContent
 * manager keyed by provider/model/credential/exact reference hash. Heavyweight stage analysis and
 * draft/patch calls reuse one 5-minute explicit Gemini cache; lightweight Gemini stays on provider
 * implicit caching. Cache creation, reuse, expiry, unsupported/invalid cache fallback, and provider
 * cache-token usage are recorded without ever making caching a generation success gate.
 *
 * v0.25.15 adds Arc Director as GRADIA's highest internal narrative manager. It builds a
 * persistent multi-turn arc from every completed canonical U+A pair, keeps a rolling beat plan,
 * gives the Input Manager and SHADOW ACT a soft current-turn brief, and reconciles the previous
 * plan against the next observed real U+A before drafting. Actual U+A always outranks GRADIA
 * drafts and planned arcs; valid divergence is promoted into an adaptive branch instead of being
 * forced back onto the old route. Initial full-history builds use complete-turn chunk scans plus
 * synthesis when necessary, while routine reconciliation consumes only newly completed U+A.
 *
 * v0.25.16 converts Arc Director from a per-turn supervisory controller into the maintenance
 * manager of a persistent Story Arc DB. It never participates as a normal draft stage. Exactly
 * every 5 completed canonical U+A turns, it analyzes the newly completed 5-turn window (or
 * bootstraps from canonical history at the first eligible boundary), refreshes current narrative
 * state, and replaces the soft plan with exactly five beats for the next five turns. SHADOW ACT
 * and Input Manager only read the DB; Character/World/Plot AIDEs do not receive future arc data.

 * v0.25.14 retires the standalone response-improvement directive layer. Its scene, agency,
 * character, dialogue, repetition, output-discipline, and profanity controls are absorbed into
 * the stage Skill library and Skill Compiler. Three compact base skills preserve scene realization,
 * user agency, and output contracts; existing skills receive the overlapping guidance/references;
 * legacy response-improvement settings migrate once into Skill priorities without overwriting
 * explicit user Skill overrides. NSFW guidance and the Risu Engine assistant prefill remain separate.
 * v0.25.13 decouples GUI interaction from active model work: settings reuse the in-memory
 * runtime snapshot while the pipeline is busy, OOC navigation renders before any context hydration,
 * OOC context collection is skipped for view/compile/clear paths that do not consume recent chat,
 * and high-frequency simple-setting clicks are coalesced into animation-frame page renders.
 * v0.15.1 keeps the RisuAI plugin iframe fullscreen and centers only the GRADIA card,
 * preventing the host container's black background from appearing as a large outer margin.
 * v0.15.0 adds a dedicated portrait mobile GUI for narrow windows: compact top controls,
 * mobile-only navigation, single-column content, and touch-sized controls.
 *
 * v0.12.16 redesigns the visible settings around plain-language choices, guided
 * presets, conversation scope, review priority, and one-click saving while keeping
 * internal numeric controls inside an expert-only section.
 *
 * v0.12.5 upgrades Character, World, and Plot analysis prompts using MARP-inspired
 * source-material isolation, fixed domain checklists, stage-specific JSON notes, and
 * concrete rewrite directives adapted to SGA's same-turn serial rewrite contract.
 * v0.12.7 keeps SHADOW ACT fixed first while allowing Character, World, and Plot
 * AIDE stages to be reordered. The selected order controls GUI layout, provider calls,
 * accumulated analysis inheritance, trace summaries, import/export, and final handoff.
 * v0.12.8 restores the provider editor helpers removed during the Core Only cleanup,
 * prevents blank-screen tab failures with a render error boundary, and presents the GUI
 * as a smaller centered settings window instead of a full-screen dashboard surface.
 * v0.12.9 integrates Living Canon 1.0-inspired authority and continuity contracts:
 * raw current context outranks agent notes, omissions are not prohibitions, knowledge needs
 * a valid in-world path, older scenes require a present bridge, last-known is not current,
 * no-replay and commit barriers prevent stale-scene reuse and premature state application.
 * v0.12.14 changes only the public-facing brand to GRADIA. The internal code name,
 * storage keys, schemas, exported configuration kinds, and compatibility globals remain
 * Serial_Gradation_Agents_for_RP so existing installations and saved settings continue to work.
 * v0.12.15 keeps the documented fullscreen iframe entry point but, after one-time
 * mainDom permission, resizes the plugin host iframe itself into a centered GRADIA panel.
 * The surrounding RisuAI interface remains visible and interactive instead of being covered
 * by a full-viewport transparent iframe. If permission is unavailable, the prior centered
 * transparent fallback remains active.
 * v0.12.18 requests mainDom permission before the fullscreen iframe is shown, so the
 * RisuAI permission confirmation remains unobstructed. After permission is granted, the
 * GRADIA title bar can drag the host iframe, and double-clicking it recenters the panel.
 * v0.12.19 hardens the settings window for PocketRisu/WebView runtimes: it identifies
 * the exact plugin iframe from pre-show state changes, uses a parent-document drag shield
 * instead of unreliable screen coordinates, preserves scroll during live trace refreshes,
 * reclamps the panel after viewport changes, and hides before restoring fullscreen styles.
 * v0.3.0 expands the provider layer to a full LIBRA-style provider core:
 * - OpenAI-compatible providers, Anthropic, Gemini, Vertex Gemini, Vertex OpenAI,
 *   Ollama native /api/chat, Ollama Cloud, NanoGPT, LM Studio, Copilot, Custom.
 * - Vertex service-account JSON / access_token / direct Bearer token support.
 * - Provider-specific URL normalization and streaming aggregation.
 *
 * v0.12.0 transplants the LIBRA 6.1.1-dev direct provider layer:
 * - 27 registered direct OpenAI-compatible API providers.
 * - Chat Completions / Responses request-format routing.
 * - LIBRA 6.1 reasoning presets and output-budget ceiling semantics.
 * - Provider-specific endpoint, header, and reasoning-payload normalization.
 *
 * v0.12.2 isolates the narrative pipeline to the RisuAI `model` request type.
 * beforeRequest and afterRequest now fail closed for submodel, memory, emotion,
 * otherAx, translate, chat, image, empty, and unknown request types.
 *
 * v0.4.0 adds an in-plugin settings GUI for presets, stage routing,
 * beforeRequest agents, afterRequest checks, direction guidance prompts,
 * and runtime debug.
 *
 * v0.4.1 aligns the GUI entry point with RisuAI plugins.md API v3 UI rules:
 * - registers a Settings menu item / optional button when available
 * - opens the iframe through Risuai.showContainer('fullscreen')
 * - hides it through Risuai.hideContainer() from the Close action
 *
 * v0.4.2 separates provider preset management from agent routing in the GUI
 * and localizes the built-in settings panel into Korean.
 *
 * v0.5.0 separates the persisted data model as well as the visible tabs:
 * - provider presets, agent slots, post-processors, prompts, and runtime settings
 *   use independent storage records
 * - provider secrets are stored in device-local plugin storage when available
 * - v0.4.x settings are migrated automatically
 * - the Korean dashboard gains overview, provider, agent, post-check, prompt,
 *   runtime, and debug pages
 *
 * v0.6.2 stabilizes the v0.6 true-gradation path:
 * - settings GUI no longer clears the whole plugin iframe body
 * - migration retry state is reset after pluginStorage failures
 * - full_draft stages may accept plain draft text when strict JSON is missing
 * - provider configuration diagnostics are surfaced in skip traces
 *
 * v0.7.0 drops the legacy analysis_scaffold gradation mode and the scaffold
 * output mode. The pipeline is now exclusively the serial full_draft flow:
 * SHADOW ACT writes the first RP response draft, then Character AIDE, World
 * AIDE, and Plot AIDE each analyze the recent chat for their domain and
 * rewrite the previous draft in sequence before it is injected into the
 *
 * v0.8.0 rebuilds the settings GUI around two top-level pages: execution flow
 * and providers. Stage routing, prompts, context limits, RisuAI references,
 * per-stage timeout/mode, runtime/injection, and JSON transfer are edited in
 * one vertical flow. Provider reasoning, Vertex credentials, and Flex service
 * controls are separated into provider-aware panels.
 *
 * v0.8.1 fixes prompt-mode editing inside the execution-flow cards: the
 * prompt-mode dropdown now mutates the persisted GUI state object directly
 * instead of a normalized copy, so selecting direction guidance immediately
 * opens and retains the direction guidance editor.
 *
 * v0.8.8 treats user-entered prompt text as creative direction guidance only.
 * Built-in stage roles, same-turn rewrite boundaries, output contracts, and
 * RisuAI reference rules remain active for the four beforeRequest stages.
 *
 * v0.8.9 hardens draft extraction for low-tier/local model output. If a model
 * writes the real draft in response_draft but leaves draft.rp_text as a header
 * stub, the parser now keeps the complete draft and rejects header-only success.
 *
 * v0.9.0 adds user-defined analysis-only agents that can be inserted between
 * writing agents. They do not rewrite the draft; their analysis is accumulated
 * into the ledger and handed to the next writing agent.
 *
 * v0.10.0 adds a RisuAI-like self response engine mode. It mimics RisuAI's
 * promptTemplate item flow and V3 lorebook activation pass over accessible
 * character/chat/module lore, then generates the final response inside the
 * plugin before afterRequest returns it.
 *
 * v0.10.1 aligns compatibility fallbacks with RisuAI API v3 guidance:
 * provider secrets no longer fall back to synced pluginStorage, and network
 * calls require RisuAI nativeFetch/risuFetch instead of silent browser fetch.
 *
 * v0.10.2 hardens partial JSON and low-tier/local model recovery:
 * hidden <Thoughts>/analysis blocks are not accepted as drafts, partial JSON
 * prefers draft.rp_text over analysis-like response_draft, and mid-sentence
 * cutoffs fall back or retry instead of being marked as clean success.
 *
 * v0.11.0 replaces fixed afterRequest post-check stages with user-defined
 * custom post-response editors. These agents revise and expand the RisuAI
 * returned response only when doing so preserves or improves its quality.
 *
 * v0.11.1 removes the execution-flow quick-jump anchor buttons because RisuAI
 * can block them in the plugin iframe.
 *
 * v0.11.2 folds built-in writing presets into one neutral unified stylepack
 * and removes named style headers from draft prompts.
 *
 * v0.11.3 removes the direct SGA-final-draft replacement output mode; legacy
 * stored replace values now fall back to draft_guided.
 *
 * v0.11.4 names draft_guided as 기본 모드 and risu_engine as 확장 모드.
 * risu_engine is now an engine-draft injection mode: the
 * RisuAI-like pass creates a stronger final candidate, then the main response
 * model receives that candidate instead of being bypassed.
 *
 * v0.11.5 strips hidden assistant reasoning blocks from recent chat history
 * before building draft, lore/RAG, and extension-mode prompt contexts. It also
 * preserves longer stage drafts internally and uses middle truncation for
 * unavoidable prompt/debug previews so draft endings remain visible.
 *
 * v0.11.6 stops auto-generating serial response wrapper headers by default
 * and strips leading # 응답/volume/chapter/Chatindex/timestamp frames from
 * stage drafts unless the actual prose starts after them.
 *
 * v0.11.7 stops truncating the visible stage draft result and "actual values"
 * JSON panels, so GUI inspection shows the same full draft stored in trace data.
 *
 * v0.11.8 narrows timestamp-wrapper stripping guidance so prose datelines like
 * "밤 10:20 PM, ..." are preserved as scene text instead of being treated as
 * decorative response headers.
 *
 * v0.11.10 raises the balanced default generation envelope for real RP drafts:
 * 90s stage timeout, 8192 provider max-token ceiling, and 1200-5000 character
 * target draft length. Per-stage token requests are still dynamically sized
 * from the target draft length instead of always spending the full ceiling.
 *
 * v0.11.13 aligns current-turn input resolution with the host's published
 * precedence rules. Supported wrappers and provenance-bearing user messages
 * are compared without guessing unknown prompt preset structures; the resolved
 * input is then shared unchanged across the entire serial pipeline. It also
 * makes optional after-response editing opt-in for new configurations and
 * keeps all visible per-agent timeout guidance synchronized with the 90000ms
 * default. Serial execution and the hosting bridge are otherwise unchanged.
 *
 * v0.12.6 removes all optional/custom analysis agents and every afterRequest
 * editor. Only SHADOW ACT and the three core AIDE stages may call models.
 * Legacy optional-agent storage is purged automatically.
 *
 * v0.12.22 removes host-panel dragging and every associated parent-DOM pointer shield,
 * geometry read, and viewport listener. The GUI now renders one sidebar section at a time,
 * suppresses full DOM rebuilds while the model pipeline is running, loads settings only once
 * per open, and replaces expensive blur/animation/shadow effects with lightweight surfaces.
 *
 *
 * v0.12.11 realigns the RAG route around documented plugins.md API v3 calls
 * and the Agents! reference pipeline: current chat indices/getChatFromIndex for
 * canonical history, getCharacter/getDatabase for setting sources, one shared
 * per-run lore snapshot, character loreSettings-aware matching, and safe CBS
 * rendering before every core stage call. Raw Hypa/Supa storage is no longer
 * serialized as a second memory source.
 *
 * v0.12.13 makes every AIDE order permutation order-independent, preserves the
 * actual inherited-note sequence, and adds a compact recommended-settings panel
 * with Fast, Balanced, and Quality profiles. Detailed stage controls remain
 * available under an advanced fold.
 *
 * v0.25.18 hardens Arc Director preset ownership and Story Arc DB reuse, and validates that
 * the dedicated Arc Director preset survives the settings GUI's explicit global-default selection during
 * an unsaved manual rebuild; invalid stored arc packages stay suspended until a 5-turn rebuild.
 *
 * v0.25.19 removes the optional Auxiliary Analyst framework and its specialist trackers,
 * custom-library UI, settings, and AIDE schema coupling. Character, World, and Plot AIDE retain
 * their core domain checks; Arc Director keeps the hardened persistent Story Arc DB lifecycle.
 *
 * v0.25.20 absorbs selected narrative-rhythm, perception-boundary, mature-scene, and
 * canon-grounded body-continuity rules into the existing Arc Director, core AIDE, and NSFW
 * contracts without adding a DB, setting, agent, pipeline stage, or LLM call.
 *
 * v0.25.21 reduces settings-GUI stalls with bounded legacy-argument prefetch, deferred
 * dirty-state reconciliation, lazy large-payload rendering, bounded Skill lists, and a
 * stable insight rail. Runtime, storage, pipeline, and provider-call contracts are unchanged.
 *
 * v0.25.22 normalizes Story Arc phases and derives effective beat slots from canonical
 * completed turns, establishes deliveredInput as Input Assist's downstream authority,
 * reuses one request-scoped static RisuAI snapshot, and adds runtime-only call telemetry.
 *
 * v0.25.28 promotes writing control above the draft-style selector. Easy Settings now starts with Novel mode versus RP mode; entering RP requires explicit confirmation and swaps to the author-directed scene-control contract while preserving/restoring Novel-mode settings.
 *
 * v0.25.29 expands Story Arc from a five-beat planner into a dual-layer narrative-continuity DB. The same five-turn Arc Director call now persists current narrative state, active/resolved threads, selective narrative locks, open questions, pending promises, turning points, relationship trajectories, and continuity warnings alongside the next-five soft beats. SHADOW ACT and Plot AIDE receive the full continuity guard, Character AIDE receives relationship/knowledge continuity, World AIDE receives only world-relevant locks, while no AIDE receives future beat plans. No per-turn LLM call is added.
 * v0.25.30 turns Story Arc into a three-layer route planner: user-lockable/inferred Arc Destination → canonical Narrative Continuity State → next-five soft beats. Adds controlled variation levels (off/low/medium/high), beat type/variation metadata, deterministic variation-slot guidance, destination-aware planning without railroading, and direct Story Arc GUI editing for destination and individual beats including save, free-slot delete, and one-beat LLM regeneration.
 * v0.25.31 promotes each next-five turn beat into a complete independent editor. Every non-elapsed T-slot can now edit completion evidence, importance, flexibility, and the existing beat fields separately, and carries an optional per-beat regeneration instruction. Manual one-beat regeneration preserves the target turn/id and all other four beats, using the user instruction only for that slot.
 * v0.25.35 redefines top-level RP as strict player-controlled agency: the accepted user input is already the full user-character contribution for the turn, SHADOW/AIDEs may write NPC/world reactions but never invent or reenact additional user behavior, Story Arc stays continuity/soft NPC-world guidance, Skills gain an RP subject gate, and both draft-guided and Risu Engine final paths inherit the same user-agency boundary. The GUI header now owns Novel/RP switching and rebuilds the full plugin settings shell into a mode-labelled interface without reloading the host chat page.
 * v0.25.36 splits final injection by top-level writing mode. Novel keeps scene-blueprint synthesis with creative/analysis auxiliary context, while Player-Controlled RP uses a dedicated NPC/world reaction finalizer with mandatory User Agency Ledger, terminal-scene anchor, current narrative-continuity guard, hard-constraint-only analysis carryover, no future/creative Scene Intent, and a separately worded Risu Engine system/user/final-tail contract. No LLM call is added.
 * v0.25.37 extends authenticated RE:TRACE next-session handoff to Narrative Archive. Branch-valid archive records and their embedding metadata are cloned as inherited historical records into the target Story Arc scope, counted and hashed in prepare/adopt/verify receipts, and preserved across chained sessions without becoming current-turn facts.
 * v0.25.38 fixes the RP action-choice and Novel three-perspective Input Assist JSON parser regression: both choice routes now use the existing relaxedJsonParse parser instead of the removed extractJsonObject helper, preventing a runtime ReferenceError after otherwise successful JSON responses.
 * v0.25.39 makes RP Input Assist emit player-native subject-omitted action/dialogue choices instead of third-person persona narration, and adds a hard interactive-turn handoff contract across SHADOW, all AIDEs, final overlay, recovery, and Risu Engine so a live scene hands initiative back to the player instead of over-closing itself. A deterministic final candidate audit also warns the finalizer about likely surviving player-subject/private-state narration without adding an LLM call.
 * v0.25.40 clarifies RP as exclusive player-character agency rather than low-initiative narration: NPCs/world may initiate, escalate, transition, reveal, depart, or naturally close a scene when causally owned by them, while every stage stops only before the next beat that actually requires a new player-character action/decision. The old broad over-closure rule is narrowed to agency-bypass closure so GRADIA no longer forces a question/open hook at every ending. Novel mode behavior is unchanged.
 * v0.25.41 separates Novel mode from RP authority at every active generation layer. Novel now treats USER as author/director and the model as full-cast scene writer, including the user persona; Classic realizes an author brief without mechanical replay, Input-inclusive absorbs supplied in-world material once and then continues the full cast, Novel Input Assist preserves core author intent rather than freezing protagonist micro-actions, user-agency-boundary Skills are disabled in Novel, Story Arc soft beats may propose protagonist beats in Novel, and both standard/Risu final synthesis use full-cast authorship. RP remains strictly player-controlled.
 * v0.25.42 simplifies the Story Arc next-five beat editor without changing its storage schema or Arc Director logic. User-facing cards now use plain Korean labels, show only the core scene plan by default, translate internal enum values into readable descriptions, and move seed/completion/variation/regeneration controls into a collapsed detail section.
 * v0.25.43 fixes the Story Arc controlled-variation editor's non-reactive checkbox. Toggling variation now immediately enables/disables the variation-kind selector and shows/hides its rationale field without rebuilding the settings GUI; newly enabled empty variation kinds default to minor_complication while draft values stay intact during the edit session.
 * v0.25.44 adds a dedicated Narrative Archive viewer under Reference Materials and turns the actual-story Beat Ledger into an inspectable, recoverable data layer. Archive entries expose their five-turn narrative snapshots, vector/recall state, and evidence without exposing vector payloads. Beat Ledger output now has an explicit object schema, string responses are salvaged instead of erased, new empty history-N placeholders are rejected, and a manual canonical-history repair rebuilds only historical ledger/compressed-history data while preserving the current destination, continuity state, and next-five plan; changed Archive ledger sections are repaired and their vectors marked for manual regeneration.
 * v0.25.48 merges the button-only Input Writer branch into the current canonical storage/RE:TRACE line. The chat action is now “GRADIA로 인풋 작성하기”: an empty composer runs scene continuation, non-empty text runs Input Assist expansion, RP/Novel keep their existing choice flows, and the completed input can be sent directly or copied for manual send. The legacy automatic RisuAI input hook is kept in code but is no longer registered, so ordinary RisuAI sends never trigger Input Assist automatically.
 * v0.25.49 defines the missing canUseInputAssistConfirmationGui capability probe used by the explicit composer and delivery picker. It fails soft to promptInput/direct delivery when the plugin container GUI is unavailable, instead of throwing ReferenceError before Input Assist starts.
 * v0.25.50 separates the explicit Input Writer composer and delivery picker from the full-size confirmation layout. Compact modal surfaces now size to their actual content instead of inheriting the 760px choice-review canvas, while RP/Novel multi-choice review keeps the large comparison workspace.
 * v0.25.52 stabilizes Story Arc identity and foreground maintenance. Arc scope no longer depends on chat title/live index, compatible legacy arcs are recovered by exact canonical-prefix hash without reanalysis, normal generation never launches a full-history Arc rebuild, and missed/bootstrap boundaries use one bounded latest-five rebase call. Manual full rebuild remains available. It also repairs the legacy lore reranker Top-K=1 regression once (then respects later user changes) and removes button-only Input Assist calls from normal pipeline call estimates.
 * v0.25.53 adds editable English/Korean/Japanese review to every RP/Novel Input Writer choice and to the final delivery picker. Explicitly selected translations override automatic-English delivery, and final delivery identity/static-handoff state is now recorded from the exact edited text that is copied or sent.
 * v0.25.54 removes the Input Manager's always-translate-to-English setting and every implicit translation branch/call estimate. English, Korean, and Japanese remain available only as explicit review actions in the choice and final-delivery editors.
 * v0.25.55 adds chat/worldline-scoped draft checkpoints for reroll and rollback. A completed draft is stored by exact request identity; when the same clean request returns, GRADIA asks before reusing it. Choosing No discards that checkpoint and runs a fresh draft pipeline, while provider retries continue to reuse their short-lived transport cache without prompting.
 * v0.25.56 replaces Novel/RP final-injection continuation prompts with one density-invariant same-turn finalization kernel. The originating user request is explicitly distinguished from a post-candidate turn, candidate event semantics and terminal beat are locked, Novel and player-controlled RP receive bounded mode-specific contracts, successful Engine output alone enters preservation mode, and failed Engine runs fall back to ordinary candidate integration instead of being mislabeled as already synthesized.
 * v0.25.57 hardens reroll/rollback draft checkpoints with a stable visible-turn match fingerprint that ignores transient system/module prompt changes while retaining chat, prior-turn, writing-mode, and language boundaries. Explicit No is now an idempotent, read-back-verified discard with an in-memory tombstone fallback, Escape can no longer silently discard a draft, and confirmation restoration always settles.
 * v0.25.58 prevents serial AIDEs from replaying repairs already embodied in the current draft. Completed AIDE summaries, domain notes, constraints, and rewrite directives are no longer forwarded as unresolved work; only durable do-not-reveal and POV/knowledge guards survive. Structural patch application also suppresses normalized exact duplicate inserts/replacements as a successful no-op while preserving repetitions that were already present in the source draft.
 * v0.25.59 fixes the Narrative Archive embedding provider selector. The shared select callback passes both the mutable draft and selected value; provider defaults now consume that exact contract, retain every selected provider through rerender, and durably reload Voyage Context and its matching endpoint/model instead of collapsing unknown object input to OpenAI-compatible API.
 * v0.25.61 parses RisuAI's leading @@ and fallback @@@ lore decorators before module/character lore activation. Decorator-only control entries are excluded instead of entering reranking or canonical reference packets, while entries with a real body retain their body and parsed activation metadata.
 * v0.25.62 replaces the module lore card grid with a two-pane browser: entry-level lore controls on the left and active modules on the right. Selecting a module enables every usable entry by default; per-entry exclusions, select-all, and clear-all are durably stored without changing legacy module selections.
 * v0.25.63 repairs condition-gated module lore delivery without assuming access to RisuAI's private global toggle store. Host-formatted request evidence recovers the exact non-empty CBS branch, independent activation drops unresolved or false empty bodies before reranking, and lore diagnostics distinguish source, rendered, and retrieved character counts.
 * v0.25.64 matches RisuAI's moduleIntergration contract by splitting comma-delimited module references before module-lore filtering, while retaining legacy array and object forms.
 * v0.25.65 fixes reasoning-output budgeting and GLM/Z.ai thinking recovery. Reasoning-enabled stage calls reserve visible-output headroom instead of reusing the prose-only budget, explicit GLM thinking-off settings now emit `thinking.type=disabled`, and thinking-only length recovery expands the completion budget while sending a real GLM disable payload instead of omitting it.
 * v0.25.66 adds a deterministic current-input hard-commitment guard with contradiction-only recovery, gives the final serial candidate a second guard before injection, enables Vertex/Gemini explicit CachedContent when an exact shared-prefix hash is projected to recur across lightweight stages, fixes explicit Input Writer/Continue call accounting, and links lore labels to profile Name aliases for current-cast detection.
 * v0.25.67 hardens lore fidelity: forced/always-active lore can no longer be evicted by the stage Top-K cut, long lore is reranked through query-relevant section retrieval instead of a fixed 6.2k middle compaction, exact-name identity boosts are suppressed when local age/gender evidence conflicts with a single-character profile, and compact relationship/address canon locks are extracted from the active lore pool for SHADOW and Character AIDE.
 * v0.25.68 upgrades GRADIA's internal lore retrieval to a field-aware BM25F layer. Section and stage-level lore ranking compute corpus IDF across separate identity/heading/synopsis/body fields with independent boosts and length normalization, then fuse BM25F with the existing fuzzy Jaccard/entity safeguards. Diagnostics expose BM25F raw and per-field contributions without changing RisuAI activation semantics or adding any LLM call.
 * v0.25.69 adds weighted Reciprocal Rank Fusion (RRF) above BM25F/Jaccard/entity retrieval. Section selection and stage lore reranking now fuse independent rank lists instead of trusting one score scale, while the existing hybrid confidence floor, protected-lore overflow, relationship locks, and identity-conflict guard remain intact.
 * v0.25.70 promotes GRADIA-owned lore search to the default retrieval path. A request-wide candidate pool is built once from the permitted character/module lore universe, RisuAI host selection and activation-key hits become RRF signals instead of candidate gates, each draft stage reranks the wider pool into its own Top-K, and section-internal chunk selection now uses BM25F + Jaccard + exact-term RRF rather than Jaccard alone.
 * v0.25.71 adds Maximal Marginal Relevance (MMR) after RRF at shared-pool, stage Top-K, long-lore section, and chunk selection. MMR preserves absolute relevance gates and protected lore while penalizing near-duplicate evidence, so redundant character/profile copies cannot monopolize limited lore slots.
 * v0.25.72 collapses the three lore activation modes into one unified retrieval engine. RisuAI host-selected lore, Risu-compatible activation keys, and GRADIA semantic retrieval are always collected as independent evidence signals, legacy mode values auto-migrate to unified, activation-key evidence becomes route-strength aware, and both the main draft pipeline and Input Assist share the same selection path.
 * v0.25.73 simplifies reference management without changing retrieval semantics. The three separate lore-management destinations collapse into one Materials page, every visible checkbox now means ‘use this item’, module/character/Hypa summaries show allowed counts at a glance, module lore gets a local filter, and search-engine/Top-K tuning moves out of normal setup into Expert Settings.
 * v0.25.74 keeps the existing GRADIA GUI design but improves progressive disclosure: stage cards and Input Assist hide rarely changed limits under expandable advanced sections, AI remains preset-first while generation/reasoning/Flex/request-body controls collapse behind advanced panels, output mode is editable again on the Output page, Story Arc maintenance and OOC connection/history are folded away, execution telemetry is separated from user-facing results, and Narrative Archive embedding exposes only common connection fields by default.
 * v0.25.75 fixes the unified-lore performance regression that could stall beforeRequest on large WingLore/module databases. Permitted lore now goes through a bounded lightweight prefilter before the precision reranker; document-level Jaccard uses linear exact-token overlap instead of fuzzy O(n²) token matching; long-lore scoring uses query-guided passage windows instead of full section/chunk retrieval; deep rerankers have fail-soft deadlines; and protected/host/key evidence remains preserved while expensive section/chunk retrieval stays reserved for explicit excerpt/debug paths.
 * v0.25.76 removes the next request-path bottlenecks without changing retrieval semantics: Continuity/Canon Lock now share one request-scoped entity index with linear alias merging and precomputed alias forms, lore prefiltering uses bounded five-window fingerprints instead of normalizing whole documents, recursive activation-key scanning caches static windows and only rechecks recursive evidence after the first pass, native-chat-copy checks consult a lightweight chat-scope cache before loading full character/chat payloads, Risu static snapshots coalesce duplicate reads through a conservative sub-second TTL cache, and buildRecentChat normalizes only the recent visible window plus the last system/meta messages.
 * v0.25.77 removes the bounded-fingerprint and candidate-sampling shortcuts from unified lore retrieval. Every permitted lore body is token-indexed in full, unchanged entries reuse an in-memory full-text index while changed entries alone are rebuilt, all permitted lore participate in first-pass BM25F/lexical ranking, stage BM25F/Jaccard and MMR consume the same full-body index, and time-budget early exits no longer leave candidate lore unscored. Cross-request Risu static snapshot TTL reuse is also removed so lore changed immediately before a request is re-read. Context-window packing remains a separate final-delivery budget and does not change search coverage.
 * v0.25.78 replaces fixed 48→24→8 lore cuts with an adaptive evidence frontier. Every permitted lore remains fully indexed; the shared pool and each stage expand beyond the configured starting count when exact host/key/entity evidence, uncovered query anchors, or a flat relevance cluster requires more material. Long lore is injected through query-ranked, offset-preserving passages built from the complete source rather than a leading truncation. Passage-level coverage-aware MMR, budget-aware selection, candidate/injection protection, and shared-core diagnostics prevent required lore from disappearing while keeping simple scenes compact.
 * v0.25.79 removes SHADOW-gated shared-lore discovery without multiplying the all-lore precision cost. One complete full-index frontier is built once, then each enabled AIDE runs a cheap stage-domain rescue lane over the same inverted index so Character/World/Plot-only candidates can join the union before CBS rendering. The source snapshot now uses the OR-union of enabled stages' reference categories, while each stage filters that snapshot back to its own character/module/reference toggles before Canon Lock, reranking, and packet materialization, so SHADOW cannot suppress a category that a later AIDE explicitly enables. The common frontier uses a linear fast path and a sub-linear optional safety ceiling, while forced/always/host/key/coverage evidence may overflow it; fuzzy identity can improve rank but only exact indexed identity may create mandatory protection. No extra database/API/model call is added; diagnostics expose stage rescue contributions, per-stage reference categories, and lore discovered only outside SHADOW.
 * v0.25.80 records the exact per-stage material-use manifest for the latest turn and shows it in Execution Results. The manifest lists the references actually packed for that stage (lore, persona, character definition, Hypa, auxiliary material), direct SHADOW Author Note, Story Arc continuity, current/terminal/recent chat context, previous-stage draft, user creative guidance, and applied Skills. Lore entries expose rank, activation route, protection reasons, and query-focused passage offsets without duplicating full source text into trace memory. This is diagnostics-only: retrieval, prompts, budgets, and model-call counts are unchanged.
 * v0.25.60 adds explicit Story Arc cold-start maintenance shared by the Story Arc and Narrative Archive pages. “최근 완료 5턴으로 기준 생성” analyzes the latest complete canonical five-turn window even off-boundary, while the full cold start processes only missing canonical windows in chronological order, saves every successful window immediately to Narrative Archive, keeps the newest result as the active Story Arc, resumes after failure without repeating stored windows, and confirms the estimated Arc Director/document-embedding calls before execution.
 * v0.25.51 fixes copy/manual-send clipboard delivery in iframe/WebView runtimes. The copy action now runs inside the originating button click before any modal restore/hide await can consume transient user activation; it tries synchronous selection/execCommand first, then navigator.clipboard, records the method for diagnostics, and keeps the dialog open with the generated text selected when browser policy blocks automated copying.
 *
 * v0.25.23 hardens those contracts after review: unavailable or cross-chat Arc state now
 * fails closed, Arc call estimates distinguish a due boundary from an already-processed
 * boundary, Input Assist snapshots cannot cross a new delivery cycle, and failed logical
 * completions receive accurate telemetry status.
 *
 * v0.25.24 ports LIBRA v1.0.26-style native RisuAI chat-copy adoption into GRADIA. A copied
 * chat independently inherits only transcript-compatible chat-scoped Story Arc DB and Writer/OOC
 * design state, never global presets or transient runtime work. Explicit copy metadata, Risu branch
 * markers, Copy/Branch titles, and a conservative five-turn transcript-prefix fallback locate the
 * source; the full character chat list is re-read through index APIs, valid session handoffs are
 * excluded, populated targets are never overwritten, and debug state records every adoption check.
 *
 * v0.25.25 adds authenticated RE:TRACE next-session handoff for Story Arc DB and Writer/OOC state.
 * v0.25.26 adds a fully separated Author-Directed SHADOW draft mode. The submitted input becomes
 * the complete scene brief for the current response; SHADOW realizes only directed beats as RP prose,
 * AIDEs may only improve those beats inside their domains, Story Arc remains read-only for current-turn
 * authority, and final synthesis cannot add an undirected plot beat merely to satisfy length or momentum.
 *
 * v0.25.27 changes Author-Directed Input Assist from input rewriting into an explicit author-choice
 * adviser. It proposes multiple alternative scene/action directions from the terminal scene, references,
 * and optional Story Arc hints, but none becomes authoritative until the user explicitly selects it.
 * Author-Directed mode always opens the choice UI, keeps the user-written brief as a separate option,
 * and never silently selects or auto-sends an AI proposal. Normal RP Input Assist behavior is unchanged.
 * Story Arc is rebased to local turns 1-5 in the new empty session instead of becoming stale.
 *
 * This plugin deliberately does NOT maintain its own long-term memory DB.
 */
\\n