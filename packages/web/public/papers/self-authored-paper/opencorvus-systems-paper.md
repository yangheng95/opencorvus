# OpenCorvus: Durable Execution and Evidence Lineage for Multi-Agent Work

Camera-Ready v2 · OpenCorvus self-authorship (builtin/research-studio). Stage 2 builtin/academic-paper-review was a separate review occurrence; both stages shared openai/gpt-6.2-sol, the OpenCorvus harness and the frozen corpus. No external or model-diverse validation is implied.

## Abstract

Multi-agent workflows must preserve which input, executor, and evidence authorized each transition. OpenCorvus separates durable task facts from transient execution, projects capabilities per accepted input, and binds settlement to explicit outputs. We examine a pinned repository, frozen AutomationBench, synthetic offline compaction replay, and four favorable showcases selected for commissioned scope, reported completion and available case material, not scored or sampled for reliability. Frozen reported strict-pass rates are 8.07% and 34.00% (+25.93 pp; 4.21× rate ratio, not causal lift); held-out rates come from different cases. Conditional export reconciliation shows that the hybrid has the highest long point mean among four reconstructable policies at all three displayed budgets; comparator marginal confidence intervals are not reported and the eight-policy frontier is incomplete. Case reports illustrate repair and evidence renewal, not population reliability or cost. [C01 C02 C03 C11 C1569 C8793 C8799 C8805 C8966 C9037 C1533 C1534 C1535 C1536]

## 1. Introduction

This is OpenCorvus self-authorship under operator commissioning. Research Studio and the completed Stage 2 `builtin/academic-paper-review` ran in separate roles and occurrences but shared `openai/gpt-6.2-sol`, the OpenCorvus harness and the frozen corpus. That separation can expose errors in a named manuscript without providing model-diverse, external human or experimental replication. RQ2 concerns the documented assignment and authorization contract, not epistemic independence. [C02 C09 C11 C12 C14]

### The problem is authority, not only memory

A conversation transcript is a useful record of discussion but a weak scheduler ledger. If a bounded context drops the message that established a result, a later summary can still repeat its conclusion while losing whether it was a hypothesis, a test report, or an acceptance decision. A longer context delays that problem, but does not close it: a copied report and its original may both be visible, a later repair may invalidate only one piece of earlier evidence, and an acknowledged request may not have executed at all. A workflow that crosses process lifetimes needs an answer independent of what the current model happens to remember. OpenCorvus chooses persisted inputs and outcomes, not the current conversational history or a second status column, as the basis of task control. [C01 C02 C06 C11]

Consider three questions an operator might ask after disconnecting: Was the request accepted? Did the specialist finish? Is the result safe to use? The design gives these questions different evidence. An ingress receipt speaks to acceptance, the occurrence and returned report speak to execution, and settlement names what was reviewed and delivered. An asynchronous scheduler message can enqueue work without answering any question about the recipient's final result. A single UI success badge could collapse these distinctions, but a resumed executor would then have to infer which pending action to repeat. The separation makes a request safe to acknowledge before its larger computation is finished, without transferring authority to the caller's remaining connection lifetime. [C06 C08 C09 C11]

Communication also crosses a trust boundary. A specialist's final prose may correctly quote a requirement or may confidently misstate it. Keeping that prose attributed is necessary for audit, but not sufficient for truth. In the design studied here, selecting a settled report does not convert it into a new user statement or a host verdict. The coordinator must still compare the report with the intended outcome and other evidence. This distinction is important during repair: a recommendation can remain a valid historical statement about the prior occurrence even when its proposed action is no longer appropriate. [C02 C07 C10 C11]

### Research questions and contributions

RQ1 asks whether the documented control plane separates repeat delivery, physical recovery and authorized continuation into distinguishable transitions. An observation of an exact accepted input replay creating a new epoch would contradict the documented contract. RQ2 asks whether the scheduler can assign independently owned work without furnishing all specialists the full global tool catalog. An exact discoverable but unauthorized leaf becoming callable would contradict the described projection boundary. RQ3 asks how a reviewer can distinguish retained evidence, explicit acceptance and a result that requires renewal. RQ4 asks which observations in the static census, frozen benchmark, offline study and live cases can be carried between workloads, and which cannot. These questions concern contract, behavior, and empirical inference separately. [C01 C02 C03 C07 C09 C10 C11 C16]

The first contribution is a source-grounded account of the authority split between stored facts, leases, and their current projection. The second is a mechanism comparison of capability projection and attributable delegation against several different units of coordination in prior work. The third is a reproducible presentation of the frozen evaluation evidence, with published rates, reconstructed comparator means and unchanged missingness. The fourth is a case-based analysis of failure recognition and evidence repair. The contributions do not include a new deployment experiment, a proof of its scheduler, or a cross-model ranking. In particular, neither a case that exercises a gate nor an exported row that shows a large gain identifies the marginal effect of the control plane. [C01 C03 C08 C09 C11 C1533 C1534 C1569 C8966]

## 2. Background and Related Work

### Different systems make different things durable

SWE-agent makes file inspection and editing first-class model actions rather than asking the model to synthesize an equivalent interaction from generic shell commands. Its paper describes an editing action with validation feedback and a history processor that compresses older observations [[1]](#ref-swe). Those are interfaces for controlling what the model can express and what it sees next. A file-edit rejection can give an agent a concrete repair target before another turn. It is not equivalent to a publication gate that identifies exact final browser evidence or a projection that filters tool authority by accepted input. The analogy is useful because both systems invest in the action boundary; it becomes misleading when tool ergonomics are treated as a security policy. [C03 C11 C16]

AutoGen supplies conversable agents with configurable model, human, and tool capabilities and defines a send/receive interaction with customizable auto-reply [[2]](#ref-autogen). This is the closest analogue to per-participant tooling and communication, but the architecture questions differ. An auto-reply termination condition determines whether a conversation continues; the OpenCorvus contract separately addresses accepted ingress, physical ownership and durable task settlement. Actual exchange between agents is compatible with auditable participant lineage, but the existence of a send operation does not establish that a later decision can resolve a source report to a particular accepted input and occurrence. Our treatment of AutoGen follows the author-hosted conference paper and COLM record; it does not claim byte identity with an inaccessible OpenReview copy. [C02 C06 C09 C11]

STORM's evidence retrieval, perspective selection and simulated writer–expert conversations address research coverage during outlining [[3]](#ref-storm). Here simulation is a deliberate synthesis method, not a provenance defect within its own purpose. The corresponding OpenCorvus question is different: if one reviewer cites an independent participant's settled report, which actual report was it, and has the producer's later narration overwritten the earlier evidence? Simulated dialogue and persisted participant evidence can coexist in a workflow, provided the latter is not inferred from dialogue roles in the former. This matters even where both workflows produce well-cited final articles. [C02 C11]

Beldi is concerned with a harder different correctness target: fault-tolerant and transactional serverless functions. Its paper describes logs arranged in linked rows and recovery of unfinished invocations using the original instance identity and arguments [[4]](#ref-beldi). This makes it the natural comparison for restarting interrupted work. An unfinished invocation recovered under its identity is not the same as a completed task later accepting a new request. Beldi's at-most-once step mechanics should not be imported as a guarantee about arbitrary remote effects in an agent harness. Conversely, retaining a terminal epoch as evidence does not by itself provide transactional effects. [C06 C07 C08]

### Reading the comparison

The unit of recovery separates two superficially similar designs. A durable function workflow such as Beldi can resume an interrupted invocation around its logged operations [[4]](#ref-beldi). For the Task boundary studied here, it matters whether the request is an interrupted execution, a repeated delivery of already accepted input, or a genuinely new instruction following a terminal outcome. Those are different questions even if all three start with the same human gesture, such as pressing a button again. The logged-operation analogue clarifies why restart should not simply rerun arbitrary effects; it does not supply the distinct semantics of accepting a later human instruction against an already sealed result. Conversely, the reopen contract is no substitute for an effect-level proof of transactional behavior. It concerns which accepted input and execution epoch the system is processing, not what an unrelated remote service has committed. [C06 C07 C08 C11]

For interface comparisons, the meaningful counterfactual is to hold the model fixed and change the work exposed at its boundary. An editor operation designed to constrain a coding action, as in SWE-agent, may be valuable without knowing the identity of a later evidence reviewer [[1]](#ref-swe). Conversely, binding a reviewer to an exact role and set of tools does not make the tool interface well designed. A conversation-based framework such as AutoGen exposes message and agent configuration as programming objects [[2]](#ref-autogen); this is related to, but does not by itself show, a distinction between typing a speaker name into text and reading a settled output from that speaker's actual Session. STORM offers a particularly useful counterexample to treating synthetic dialogue as inherently undesirable: simulated questions are used to broaden research coverage [[3]](#ref-storm). The test is not whether simulation occurs, but whether a downstream reviewer mistakes that synthesis technique for an independent participant's witnessed result. [C02 C03 C11 C12] The comparative matrix uses seven dimensions with a narrow evidence rule. The OpenCorvus column describes the frozen source; the other columns describe the papers, not all features of the associated products, today or at any other release. “NE” means not established in the cited paper. An analogue is an affirmative fact of different semantic scope, not credit for satisfying the exact dimension. This makes the matrix asymmetric in evidence, deliberately: the alternatives help expose design trade-offs, not rank implementation completeness. [C01 C02 C03 C05 C07 C15 C16]

<a id="tbl-comparison"></a>

**Table 1. Published analogues are not feature-equivalence claims. (Tier A / publications)**

| Dimension | OpenCorvus (Tier A) | SWE-agent | AutoGen | STORM | Beldi |
| --- | --- | --- | --- | --- | --- |
| Durable control plane | Fact/lease reducer [C01] | NE | NE | NE | Contrast: unfinished intent recovery |
| Versioned SQLite state | Sequential schema migration [C05] | NE | NE | NE | NE (linked DAAL logs are not migrations) |
| Capability projection | Routine grants; exact specialist reveal [C03] | Analogue: action interface | Analogue: per-agent configuration | NE | NE |
| Real participant lineage | Exact attribution [C02] | NE | Analogue: send/receive | Contrast: simulated dialogue | NE |
| Terminal Task reopen | New input vs. replay [C07] | NE | Contrast: conversation termination | NE | NE (unfinished recovery only) |
| Real-browser acceptance | Distinct browser tool IDs; case review is separate [C16, C8966] | Contrast: local lint | NE | NE | NE |
| Multi-channel runtime | Catalog and implementation kind [C15] | NE | NE | NE | NE |

<a id="tbl-overlaps"></a>

**Table 1 (continued). Version-specific mechanism comparisons; NE means not established by inspected evidence. (Tier A / publications)**

| Published work | Positive mechanism | OpenCorvus boundary / evidence limit |
| --- | --- | --- |
| Durable Functions (2021) [[5]](#ref-durable) | Deterministic record–replay; durable progress (§§5–6) | NE for operator-authorized post-terminal reopen; recovery is not fresh admission. |
| in-toto (2019) [[6]](#ref-intoto) | Signed layouts and functionary links (§§3.2.1–3.2.2) | Exact participant and subject attribution; no equivalent cryptographic guarantee established. |

Durable Functions (2021, §§5–6) formalizes deterministic replay and durable progress with volatile workers [[5]](#ref-durable); that recovery comparison does not establish a fresh operator-authorized OpenCorvus epoch after terminal settlement. In-toto (USENIX Security 2019, §§3.2.1–3.2.2) documents signed layouts and functionary links binding authorized actors and materials/products [[6]](#ref-intoto). OpenCorvus binds participant outputs and acceptance to explicit subjects and revisions; no equivalent cryptographic guarantee is established. These are version-specific positive overlaps, not a feature-absence or priority survey.

A design focused on a single coding loop can prioritize fast local feedback over durable cross-expert handoff. A synthesis system can simulate expertise to discover questions without allocating independent workers. A serverless workflow can make progress by deterministic step replay without interpreting reviewer prose. By contrast, a task-oriented harness must accommodate operator follow-up and conflicting human-readable evidence without making either a retry policy or a hidden state update. The benefit is explicit authority at handoff time; the cost is additional state identities and paths of reconciliation. No comparison here establishes that this cost is worthwhile for a short, single-session workload. [C01 C02 C07 C08 C09 C11]

## 3. System Architecture and Single-Source Invariants

### I1: Persist authority, derive status

The architecture describes the projection as Reduce(immutable facts, immutable policy, valid leases, current time), and the queue as a hint over unresolved projection. This is a single-source invariant about ownership, not a claim that nothing is cached. A pending item is not an instruction to execute from the queue alone. With a duplicated wake, the consumer rereads the durable authority; with a lost wake, a reconciliation path can still find unresolved work. Derivation against current time explains why two reads of identical stored facts may legitimately disagree about whether a lease remains valid. The wake is neither proof of a worker nor evidence of successful completion. [C01 C08]

One alternative is to store `running` in the Task row and clear it on shutdown. That representation offers a simple query, but a process loss can leave it stale, and a replacement worker must decide whether to overwrite it. A reconciler based on facts separates the question “what was actually accepted?” from “which live owner, if any, can act now?”. Another alternative is to make the queue the transaction log. That works only when the consumer can recover the other authorities that govern the attempted action. In this design the queue is not asked to preserve the entire semantics of a Task, operator interaction, or immutable output. [C01 C06 C08 C11]

### I2: Preserve actual participant lineage

In a worker continuation, the visible incremental input remains a visible text Part, and selected settled reports can enter as bounded attributed excerpts. The identity of the Session, Message, author, and Part survives quotation. A same-Task move retains original Part identity rather than fabricating a fresh author at the destination. This allows inspection of the relationship between the excerpts and their source without granting the excerpt greater authority than the original. It is not a guarantee that all historical passages are in the next prompt or that all redacted material can be recovered. [C02]

The alternative of serializing every upstream response into a new “user” prompt is simpler for provider adapters but conflates the creator of the prompt with the translator of the material. The alternative of passing only artifact identifiers maximizes prompt economy but may leave the worker unable to discriminate an excerpt from a reported result without another read. The design occupies a useful middle ground: control input is visible and bounded, while the full audit route remains outside the local prompt. This creates two separate budgets, what is relevant to the current model turn and what remains recoverable by exact identity. Treating the latter as though it were prompt context would overestimate what a worker actually saw. [C02 C03 C11]

### I3: Project routine tools directly, discover specialist tools exactly

The capability surface is tied to the accepted input. Routine authorized tools appear directly at the initial projection. A specialist result may expose candidate metadata; only an exact reveal for an already granted leaf activates the corresponding capability. Fuzzy search is useful for finding related names but cannot by itself name an execution authority. Reveal is not execution and is not approval. The important comparison is with an instruction that merely tells the model to avoid an exposed tool: in that alternative, availability and permission are conflated at the provider boundary. Here the discoverable names, active schema, and operation itself are distinguishable. [C03 C12]

A practical consequence is that inspecting the static catalog cannot answer whether a worker could act at a past occurrence. The question needs the package revision and projected grant context, not the tool name alone. Conversely, absence from the initial tool list is not evidence that the platform lacks an authorized specialist leaf. This preserves a direct path for routine calls without assuming that every namespace extension is loaded into every prompt. The source does not establish an attack-resistance rate for this boundary or an upper bound on tokens saved by projection. [C03 C12 C16]

### I4: Keep the provider route streaming

The documented wrapped provider call uses the streaming SDK route `streamText`. The narrower meaning of this invariant is that the specified model call path is streaming; it is not a statement about packet framing inside every underlying service. Streaming provides a natural point for separating what has been delivered from what is still outstanding, but the source route alone does not guarantee interruption-free execution or exactly-once remote calls. In particular, an observed text fragment cannot substitute for an attributable settled report. Recovery needs its own authority rather than deriving success from the last emitted chunk. [C02 C04 C08 C11]

### I5: Version the local durable schema

The SQLite architecture separates initialization, validation, and sequential migration. `PRAGMA user_version` records the completed version; a baseline and immutable migration sequence describe the path, not a writable history to patch in place. This gives retention of user data an explicit implementation mechanism rather than requiring deletion of the state store for upgrades. That is a design goal, not evidence that every user database survives every upgrade. The inventory's migration count and the runtime schema version answer different questions; substituting one for the other would make even a correct repository census misleading. [C05]

<a id="fig1_architecture"></a>

![Figure 1. Tier A. Components grouped by function; placement does not imply a route. Static browser IDs do not prove live visual acceptance.](figures/fig1_architecture.svg)

Figure 1. Tier A. Components grouped by function; placement does not imply a route. Static browser IDs do not prove live visual acceptance.

**Description.** Six conceptual boxes group ingress, control and persistence above capability projection, streaming execution and delivery. There are no directed edges. Ready channels, providers and built-in tools are declared counts, not active grants or deployment tests. [Table 2a](#tbl-platform)

<a id="fig2_codebase_anatomy"></a>

![Figure 2. Tier A. Source and test LOC are separately classified; capability counts are declarations, not deployment tests.](figures/fig2_codebase_anatomy.svg)

Figure 2. Tier A. Source and test LOC are separately classified; capability counts are declarations, not deployment tests.

**Description.** Ten stacked bars start at zero and show separately classified source and test lines of code; combined totals are printed at right. Zero test LOC assigned here is not coverage. A separate list shows declaration counts with unlike denominators. See §6 for interpretation. [Table 2c](#tbl-subsystems), [Table 2a](#tbl-platform)

Figure 2 is displayed here to keep the figures sequential; §6 interprets the pinned census and Tables 2a and 2c supply its exact values. Figure 3 follows the durable Task discussion in §4.

## 4. Durable Task and Mission Control Plane

### Admission, replay, and authority to execute

Consider a caller that receives an acknowledgement but loses its connection before it observes a worker result. It has evidence of admission but not settlement. With a new request on every reconnect, the client might observe a later success without learning whether it also started earlier work. With an exact replay of the accepted request, the documented boundary instead brings the caller back to the stored resolution. This matters when configuration has changed in the meantime: rediscovering today's defaults would answer a different question from identifying the request previously accepted. The proper evidence for the caller is therefore an accepted identity and a later independently queried execution view, not a promise that the response and the work finished together. [C01 C06 C08]

In the inverse failure, suppose that a worker finished an operation but a client did not see an acknowledgement for its follow-up request. One cannot use a matching screen label or Task title to decide which effects belong to that input. Exact request replay and a fresh follow-up have different consequences because one observes the existing acceptance and the other can add work. If two resolutions under the same identity disagree, returning the newer one would make the caller's retry depend on whichever attempt the system happened to see last. The documented conflict behavior is the more useful failure mode: it makes the mismatch visible before an observer infers new execution from a repeat. This is identity protection, not deduplication of arbitrary semantically similar human requests. [C06 C07]

The distinction also limits what one can demand of the queue. A queue can prioritize and trigger a wake, but a wake record alone cannot explain which input was accepted, whether a lease is still valid, or whether an earlier result already sealed the current work. A comparison based only on queue messages would classify duplicated wake hints and duplicated accepted requests alike. The reducer's documented inputs give a stronger comparison: hold accepted facts and policy fixed, vary the validity of the lease and the observation time, and inspect the derived status rather than demanding every observer read the same transient state. The choice trades a cheap standalone status flag for a status whose authority can be reconstructed from named inputs. [C01 C06 C08]

A request can be accepted before the model is started. For global creation, the contract freezes the caller request and uses the stored resolution and accepted identity on replay; it does not resolve the original request again against changed defaults. Inside a Project, supplied identity aliases are reconciled together. No winner permits creation, an existing consistent winner may gain additional aliases, and conflicting winners produce a typed conflict. Consequently an idempotency key is neither permission to change an accepted request nor a request to compare the new installation against historical settings. If retention has removed the accepted identity, a typed unavailable reply is preferable to silently allocating a replacement. [C06]

The asynchronous scanner belongs to the Project, not to the HTTP or UI transaction that acknowledged the request. Re-entry crosses the post-commit boundary, and subsequent reconciliation and FIFO leases govern physical execution. This division avoids treating caller disconnect as durable withdrawal of an accepted request. It also means that attempting a second send in order to “ensure” work happened can have different effects depending on whether it is an exact replay or a new request. If the user intent is ambiguous, the distinction cannot be recovered merely from the fact that both messages look similar. Authority follows the durable identity. [C01 C06 C07 C08]

An adversarially ordered delivery illustrates the distinction. Suppose creation commits, the response is lost, and the client resends the original request while a detached scanner is already running. The reader of the creation contract must resolve the original Task before scheduling, even if its execution has not yet produced a result. The scanner has a different obligation: decide whether recovery or acquisition is allowed given the persisted facts and current lease. If the duplicated request comes after settlement and is an exact retained replay, settlement is not invalidated merely because the server saw the same request again. These are consequences of the documented identity rules, not results from a timed crash experiment. [C01 C06 C07 C08]

The alias intersection also excludes an ambiguous “pick whichever is newest” rule. If two aliases resolve to different Tasks, choosing one could attach an input to a task with a different creator or evidence baseline. A typed conflict forces the caller to resolve the discrepancy. Retaining accepted resolution is similarly important across a package change: a repeated request names the original accepted identity and should not authorize allocating a new worker package just because the current default has changed. One can test this mechanism by varying the resolution environment between two identical admissions while keeping the accepted request identity fixed. The expected invariant concerns identity, not equality of model outputs. [C06 C09 C12]

### Reopen is not recovery

The long-horizon report describes a terminal reopen and an operator request to retain 82 v1 files (`sources/empirical/cases/long-horizon-research.mdx`, lines 31–35). The historical audit reports nine immutable-reference checks across mixed v1/v2 evidence and inspection of the producer's 82-file byte comparison (`sources/empirical/compaction-v2/audit.md`, lines 34–37). We did not independently verify all 82 files against matched before/after inventories. The immutable historical resources, working files, and renewed browser witness are distinct. [C07 C11 C8966]

An audit of an additive reopen has a different witness from an audit of restart. For the former, first name the sealed baseline rather than following the latest successful version. Then identify the distinct accepted follow-up and compare the baseline evidence with what the later occurrence selected or superseded. A reproduced file with the same title is insufficient: if the old bytes were overwritten and only a narrative record remained, the reviewer could no longer inspect the old deliverable as delivered. This is a test of the documented contract, not a test completed by the historical case. For restart, the relevant test instead follows an already accepted input through reconciliation without treating the wake as another instruction from the operator. These two witness patterns prevent a successful recovery from being presented as proof of preservation across a terminal revision. [C02 C07 C08 C11]

Use T for a Task aggregate, e for its current epoch, and o for a physical execution occurrence. These are explanatory variables, not database field names. An exact accepted follow-up replay maps to the existing Message and ingress for T; a different authored input under the same request identity conflicts. A new authorized terminal follow-up can open the next epoch while the prior one remains historical. A scanner taking over unresolved activity is not, by that act, accepting new intent. The design does not promise that every arbitrary workspace file is immutable across epochs: task history, exact published artifact bytes, and a mutable worktree are distinct resources. [C01 C07 C08 C09 C11]

For the operator, the distinction matters most when the previous result has a defect but still contains reusable work. Restarting from a blank aggregate obscures why an apparently completed result is under repair; mutating an old terminal loses the fact that a prior review occurred. A new epoch can preserve both the original decision and the new repair input. When a consumer asks which result is current, it should resolve the selected occurrence and evidence rather than using the mere existence of an earlier success as an answer. The preserved history does not imply the earlier result was correct. [C07 C10 C11]

### Mission schema versus acceptance evidence

A worked counterexample is a well-formed request that refers to an invisible or unverified capability by a plausible name. A shape validator is useful even in this setting: it can reject malformed or duplicated identifiers before more expensive resolution. Passing that check does not prove a corresponding package is installed or that an agent can call a named tool. In the same way, a follow-up containing the text of a review approval is not a verified resume. The structured path ties the follow-up to an actual Message, Session, Task and ledger epoch, and the reviewed terminal identity remains part of the evidence. This separates two desirable but noninterchangeable properties: rejecting invalid data at the schema boundary and accepting an authorized operation in a particular execution. [C02 C03 C10 C12]

The Mission shape checks Squad identifier form and uniqueness and requires a nonempty visible list. It does not establish installed membership at that schema anchor. An acceptance-resume operation has a separate obligation: reconstruct the approved structured resume from its real Mission-authored root Message and the named receipt and acceptance ledger, checking Task, Session, ledger epoch, and reviewed terminal identity. A generic follow-up with words that resemble a resume is not equivalent to that typed operation. The architecture therefore supplies evidence about the provenance of the request without implementing a natural-language oracle for its quality. [C02 C06 C10]

The acceptance ledger and the Task history should not be read as competing state machines that happen to synchronize. The former records what criterion and evidence justify further action; the latter records which execution was accepted and how it settled. A failed review of one criterion need not erase other accepted evidence, and a previously completed Task may still need an explicitly authorized repair. An independent check should therefore be attached to the exact revision it reviewed. A checker inspecting a new revision is doing new work, not causing the old receipt to become false. [C07 C10 C11 C14]

### Recovery avoids guessing remote outcomes

The architectural claim is that project-owned reconciliation rereads durable authority and uses leases to recover accepted work. It is not that the runtime resurrects process memory, requires no repeated inference, or can determine the outcome of every remote effect from a missing local reply. The write-ahead request and exact outcome are valuable precisely because those questions differ. A crash near the side-effect boundary cannot be settled by changing the current status label alone. A user must still reason about the operation being attempted and the external evidence available for it. [C01 C06 C08]

There are three useful observation points for evaluating recovery: before durable admission, after admission without a settled execution, and after execution without available acceptance evidence. The first calls for resolving whether an accepted request exists; the second calls for reconciliation of unresolved work; the third calls for inspection or remediation of delivery. Applying one generic retry rule to all three could duplicate accepted work, fabricate execution history, or review the wrong output. The architecture allows the Task status reader to preserve these distinctions even when an earlier process-local view has disappeared. It does not imply a deterministic answer for every external call that lacked a confirmed outcome. [C01 C06 C08 C11]

From a systems perspective, the Project owner is a necessary part of this reasoning. An ingress that resolves an identity in one Project cannot rely on another Project's scanner to decide its execution. Ownership validation and the transition out of the database's post-commit context matter independently: the former constrains which records may be acted on; the latter constrains how physical execution is attached to the live owner after the accepting call returns. A test of the architecture should vary both, presenting valid input under the right owner as well as checking that a mismatched owner does not become an alternative path to completion. This paper does not test cross-project credential isolation. [C06 C08 C10]

<a id="fig3_mission_lifecycle"></a>

![Figure 3. Tier A control concepts and one reported Tier D repair. Terminal reopen was reported; retention of 82 v1 files was requested. The historical audit reports nine immutable-reference checks and inspection of the producer comparison, not independent verification of all 82.](figures/fig3_mission_lifecycle.svg)

Figure 3. Tier A control concepts and one reported Tier D repair. Terminal reopen was reported; retention of 82 v1 files was requested. The historical audit reports nine immutable-reference checks and inspection of the producer comparison, not independent verification of all 82.

**Description.** The upper row groups accepted input, active occurrence and specialist dispatch. Below, the blocked visual-review route goes from review to repair; the return route is preview restoration followed by fresh capture. A separate route from terminal review to follow-up requires new authorized input. Exact replay does not reopen; recovery handles unfinished work. Historical immutable evidence and the renewed browser witness are distinct.

## 5. Expert Squads and Governed Composition

### Fixed authority, dynamic work assignment

For RQ2, separate the question “can they act independently?” from “can their outputs be accepted independently?” Consider a numerical checker and a visual reviewer. Both can receive a frozen candidate and inspect it without changing the other's input, so concurrent assignments need not mean a shared mutable working state. Their findings still answer distinct questions: the numerical reviewer can reconcile reported results while the visual reviewer can find a clipped axis; neither result grants the other review authority. A scheduler can join the evidence and decide whether repair is needed. If it merely queued a follow-up, the queue receipt is not the missing reviewer result. This separation argues for a join on evidence subjects, not on the existence of multiple conversational turns. [C09 C11 C12 C14 C16]

The package layer binds a Squad revision, projected identities, templates and capability references. A scheduler chooses the ready set of genuinely independent work; an independent first dispatch has its own fenced identity and Session. A continuation of responsible work preserves its lineage instead of making previous outputs appear to come from a fresh independent worker. This difference matters for an audit that uses “independent” as a statement about responsibility: calling the same Session again with a new prompt may improve its answer, but cannot create a separate historical producer of the earlier answer. [C03 C09 C12]

Workflow descriptions can organize available responsibilities without implying that the engine runs a fixed directed acyclic graph. Some work becomes schedulable only after the exact evidence is known, and some problems require repair by the original worker rather than a new specialization. A prescriptive graph can simplify reproducibility when the task shape is fixed. A scheduler choosing from scoped responsibilities can accommodate unforeseen evidence gaps, but decisions about readiness must then be inspectable to distinguish an intentional repair from silent drift. The source describes package and dispatch boundaries, not an optimal scheduler over all possible assignments. [C09 C10 C11 C12]

### Composition does not union privileges

The projected tool surface produces two different observables for a reviewer. At revision zero, a routine authorized leaf should already be visible to the intended worker, so an unnecessary search requirement would change the performance and usability of the ordinary path. For a specialist leaf, a fuzzy match is evidence of discoverability, not evidence of an activated tool. In either case, inspecting a declared tool ID does not prove an invocation took place, and invoking it does not certify task completion. A useful acceptance probe would record these observations separately for the same occurrence rather than pool all the tools listed by a parent and all its workers. The product trade-off is that a richer static catalog increases what can be discovered but cannot answer which operation this worker could actually perform against a particular subject. [C03 C11 C12 C14 C16]

There are simpler designs worth considering. Granting all participants a common tool set makes it easy to substitute one worker for another, but the resulting transcript carries less information about why a restricted action was available. Requiring the scheduler to perform every operation preserves a central point of visibility, but would couple unrelated specialist checks to the scheduler's own interaction loop. A frozen per-occurrence grant policy takes a middle position: assignment can vary without treating every convenient handoff as a change to authority. It also makes reassignment a design decision with real costs. If an old grant model does not contain a required operation, changing a paragraph in a worker message is not a way to repair it. Evidence for a resumed role should distinguish continuity with the original responsible Session from a genuinely independent dispatch and its identity. These are comparative design consequences, not measured scheduling improvements. [C03 C09 C12 C14]

The catalog describes an `opencorvus-self-paper` composition pattern and separately lists `academic-paper-review`. This is evidence of a declared composition, not proof that a later peer review happened. Cross-Squad allocation can use one Squad's analysis as another's input, while exact evidence retains the original producer authority. A reviewer should not become the author of a number by repeating it, and the writer should not treat the package name as proof that a set of sources was checked. This is especially relevant to self-authored work: the review boundary must be visible in the output, not inferred from a different agent role label. [C02 C10 C11 C12 C13 C14]

Rather than allowing all members to use the union of their tools, the projection makes each occurrence's authorized routines explicit and specialist discovery bounded. A checker inspects evidence through granted tooling without maintaining an ad hoc shadow list and without mutating the input under review. An alternative “check by recreating the report” may be valuable as an independent experiment, but it does not verify the exact object a downstream user will consume if producer and checker read different bytes. The checker role's operational value comes from testing a named output and reporting the discrepancy rather than silently altering it. [C03 C11 C12 C14]

This design has an observable fork between information availability and execution availability. An authorized routine can be offered at the start of a physical turn; specialist metadata may be discoverable without activation; and an exact reveal can make a previously dormant authorized operation available. These observations do not collapse into one measure of tool breadth. For example, a search result may be useful to explain why the wrong specialist was selected even when its leaf cannot be invoked in that occurrence. The alternative of counting visible tool definitions across all workers would miss both the initial permission set and subsequent exact reveals. [C03 C09 C12 C16]

Consider a numerical discrepancy that survives an initial independent check. A defensible repair workflow keeps the original check attached to its original values and identifies who produced the new values. If the renderer changes rounding or introduces an additional aggregate, it is not enough to reuse a positive receipt for the source calculation. This does not require every verifier to be a new Squad; it requires that the check's independence and predicate be explicit. The actual named comparison should describe whether the check reused the original role's work or read the exact revised artifact from a distinct participant. [C02 C09 C10 C11 C14]

### Evolution and evidence continuity

Binding a package revision gives historical dispatch meaning even as newer package definitions become available. The bound definition of a past task and currently resolvable platform references are not necessarily the same authority; the static comparison does not assert that every dependency is frozen. Reusing historical evidence is defensible where the exact inputs, output and applicable mechanism remain the same. It is not a license to re-use a gate whose subject changed. Composition trades simplicity of a single pipeline for explicit attribution of responsibility and a more nuanced rule for deciding how much evidence to carry into a subsequent scope. [C02 C09 C10 C11 C12 C13]

## 6. Monorepo, Runtime Surfaces, and Observability

### Census by classification, not by advertised capacity

The inventory is a view of a pinned source tree. It reports 11 packages, 95 core subsystems, 740,310 source lines and 310,055 test lines. These are repository classifications, not executed statement coverage. The top-subsystem stack ranks by combined lines. A zero in the test segment means the inventory assigned no test lines to that subsystem; cross-subsystem integration tests could still exercise it. For the same reason, a larger source stack does not indicate higher runtime cost or a stronger invariant. The unit and grouping must be carried with the number when it is reused. [C19 C53 C45 C55 C57]

The platform declarations report 71 built-in tools, 87 model providers, and 2,579 models. Channel readiness filters catalog entries on planned implementation kind: 13 ready versus 14 planned. These counts cannot prove that an account is authorized for a listed model, that each channel has been tested in deployment, or that each tool is available to a particular Task. Nor should the inventory's native option converters be added to channel entries as another measure of chat availability. The declarations and the per-occurrence contract are different measurements of different units. [C03 C12 C15 C16 C1442 C1438 C1439 C1440 C1441]

The catalog, core built-in entries, listed bundled agents and total bundled specialist roles are distinct censuses. In particular, the role count is not an estimate of concurrent workers, distinct model backends, or completed sessions. Census definitions permit version-to-version inspection when classifications stay comparable; they do not supply denominators for the success-rate comparisons. Reading the full package table alongside the subsystem bars prevents attributing the core packages' classifications to all frontend or runtime code. [C09 C12 C59 C60 C61 C1456]

<a id="tbl-platform"></a>

**Table 2a. Declared platform census; counts have different populations. (Tier A)**

| Quantity | Count |
| --- | --- |
| packageCount | 11 |
| coreSubsystemCount | 95 |
| totalSrcFiles | 2,315 |
| totalSrcLines | 740,310 |
| totalTestFiles | 1,279 |
| totalTestLines | 310,055 |
| sqliteMigrationCount | 9 |
| coreBuiltinSquadCount | 3 |
| bundledCatalogSquadCount | 119 |
| listedBundledAgents | 559 |
| totalBundledSpecialistRoles | 677 |
| Built-in tools | 71 |
| Providers | 87 |
| Models | 2,579 |
| Ready channels | 13 |
| Planned channels | 14 |

<a id="tbl-packages"></a>

**Table 2b. Package census; LOC classes are source and tests. (Tier A)**

| Package | Version | Source files | Source LOC | Test files | Test LOC |
| --- | --- | --- | --- | --- | --- |
| opencorvus | 0.1.63 | 1,335 | 380,665 | 1,001 | 270,019 |
| @opencorvus-ai/overlay | 0.1.63 | 688 | 219,643 | 192 | 26,345 |
| sdk | NR | 30 | 62,036 | 15 | 2,542 |
| @opencorvus/web | 0.1.0 | 161 | 57,285 | 10 | 1,327 |
| @opencorvus-ai/channel-runtime | 0.1.63 | 41 | 6,081 | 28 | 5,375 |
| @opencorvus-ai/plugin | 0.1.63 | 21 | 5,995 | 5 | 1,542 |
| @opencorvus-ai/util | 0.1.63 | 30 | 4,782 | 17 | 1,685 |
| @opencorvus-ai/transport-protocol | 0.1.63 | 5 | 1,964 | 8 | 1,095 |
| @opencorvus-ai/channel-config | 0.1.63 | 1 | 1,613 | 0 | 0 |
| @opencorvus-ai/script | NR | 2 | 135 | 1 | 78 |
| inspect-benchmark | NR | 1 | 111 | 2 | 47 |

<a id="tbl-subsystems"></a>

**Table 2c. Figure 2 subsystem marks, at exact LOC counts. (Tier A)**

| Subsystem | Source LOC | Test LOC | Combined LOC |
| --- | --- | --- | --- |
| engine | 34,658 | 0 | 34,658 |
| session | 27,714 | 0 | 27,714 |
| server | 19,606 | 0 | 19,606 |
| expert-squad | 16,890 | 0 | 16,890 |
| tool | 16,738 | 0 | 16,738 |
| mcp | 15,977 | 0 | 15,977 |
| orchestrator | 13,667 | 0 | 13,667 |
| project | 12,199 | 0 | 12,199 |
| provider | 12,166 | 0 | 12,166 |
| storage | 9,853 | 0 | 9,853 |

### State seen by the operator

An operational inspection can distinguish three versions of “visible.” A capability listed by the project catalog is visible to source inspection. An event delivered to a panel is visible to an observer. A capture included in the final review is visible as evidence of a particular viewport and rendered subject. The distinction matters when the service ceases to answer after a success: an earlier capture remains evidence of the earlier rendering but is not a measurement of reachability now. Likewise, a fresh capture from a repaired service does not retroactively prove that the prior endpoint could have been accepted. Captures are therefore valuable precisely because their subject is narrower than general claims about availability. The long-horizon case allows this distinction to be checked as a sequence of observations, while the tool declarations alone do not. [C01 C11 C16 C8966]

The authorizing state and surfaces that display it have different responsibilities. An occurrence can be represented after process loss without asserting that its historical stream is still active. If a panel or report derives its evidence from an exact output locator, a later refresh can identify what was retained without promoting a separate UI cache to another authority. The static browser catalog exposes distinct serve and capture operations. Merely seeing both declarations cannot establish that a browser was launched or a particular final entry point inspected. An operator seeking visual acceptance must ask which artifact and target were actually shown. [C01 C08 C11 C16]

This difference explains why a browser-reviewed product should not be inferred from the accessibility of a port alone. An HTTP response can prove reachability of a resource; an exact capture can verify what appeared at that target; an explicit acceptance decision must still judge whether it was usable. The live closed-port repair illustrates the gap rather than strengthening the static declaration. Likewise a detached scanner and a channel receipt answer whether work is durable or routable, not whether the same success criterion applies on every surface. [C06 C08 C11 C15 C16 C8966]

## 7. Empirical Evaluation and Production Case Studies

### Tier A: What the static evidence can test

The repository and declaration census tests whether the snapshot contains the named classes and whether their reported counts can be parsed and reconciled. The architecture claims are inspected contracts and selected declarations, not static analysis proving every caller conforms. The two belong together only at the level of scope: the census fixes what revision and population the contracts refer to. A useful further verification would target record ownership and lineage through an interrupted run, rather than testing whether a copy of the declaration merely prints the same integer. [C01 C02 C05 C08 C15 C16 C19]

### Tier B: Frozen automation strict pass

The outcome can be used as a frozen descriptive contrast even when it cannot support case-level diagnostic claims. For example, an analysis of where the assisted system changed answers would require the joint outcomes: cases that pass both, fail both, or switch in each direction. A gap between displayed rates establishes none of those cells. Reconstructing the cell counts by multiplying the published rate by the case label would be especially misleading for the unassisted figure: the retained fractional percentage is not an integer count of binary case outcomes at that denominator. Treating the displayed percentage as the observed source object preserves a checkable contrast without inventing its aggregation history. [C1533 C1534 C1535 C1536]

The two contrast scales answer different questions about the same displayed outcomes. Percentage points keep the comparison on the original strict-pass scale; the ratio is sensitive to the small baseline and should not be mistaken for a gain in the count of all work completed across other samples. If a claim is about an advantage over another named model, the necessary design would put those models on the same cases with the same scoring and comparable resources. The held-out panel serves a different function: it gives a reader a sense of the numerical scale used elsewhere in the source. A detached legend or a single sorted leaderboard would turn that descriptive context into an apparent comparison that the underlying records cannot support. [C1533 C1534 C1535 C1536]

The frozen display compares unassisted and Mission Base reported strict-pass rates for openai/gpt-5.6-luna. The nominal N=100 label applies only to the frozen block and is not a verified common denominator. The reported rates are 8.07% and 34.00%, a difference of +25.93 pp and a 4.21× rate ratio, not causal lift. The export does not verify aggregation, weighting, pairing, scoring, or matched effort. No pass count or confidence interval is inferred. Figure 5 follows Figure 4 in the Tier D discussion. [C1530 C1532 C1533 C1534 C1535 C1536]

The official held-out comparators use a different set. They establish numerical scale only. A paper might be tempted to order all values by strict pass and place Mission above all held-out bars, but such ordering would confound the different sampling frames with model or system differences. Figure 5 therefore uses separate displays with no common ranking encoding. Nothing here isolates whether model interface, decomposition, extra inference, or verification accounts for the frozen difference; that requires matched intervention data beyond the snapshot. [C1533 C1534 C1537 C1538 C1539 C1540 C1541 C1542 C1543 C1544]

<a id="tbl-benchmark"></a>

**Table 3. Reported strict-pass rates; held-out values are scale references only. (Tier B)**

| Sample | Run or model | Reported rate / contrast |
| --- | --- | --- |
| Frozen (nominal N=100) | Unassisted | 8.07% |
| Frozen | Mission Base | 34.00% |
| Frozen | Difference (not causal) | +25.93 pp |
| Frozen | Rate ratio (not causal) | 4.21× |
| Held-out (different cases) | Gemini 3.7 Flash High | 30.44% |
| Held-out (different cases) | Claude Opus 5 Max | 26.94% |
| Held-out (different cases) | GPT-5.6 Terra Max | 21.00% |
| Held-out (different cases) | GPT-5.6 Sol Max | 19.63% |

### Tier C: Offline replay design and observables

Our statistical interpretation is conditional export reconciliation, not prospective preregistration or raw-score regeneration. The design metadata documents the reported design but not when it was locked. The historical audit records 128 `isArtifact` fact annotations on non-`tool_artifact` turns across 94 trajectories. Typed-turn eligibility was retained in the audit; annotation authority is unresolved, and salience, typed artifacts and override metadata may affect both policy inputs and mechanical scoring. Exact paired values/ranks, bootstrap draws or a complete pinned generator, and a timed design lock are absent; reported inference remains conditional on the exports. [C1569]

The offline study compares budget-constrained representations of earlier turns, not live provider executions under those policies. The design crosses synthetic trajectories, policies, budget levels and seeds to yield 28,800 evaluated outcomes. An outcome is a policy/budget/seed replay on a trajectory, not an independent draw of a user. The stratified exports distinguish short, medium, and long histories. For the long regime, every source trajectory has the same fixed turn count; the exported taxonomy is grouped by policy, budget and counter. The benchmark can therefore test specific losses under compression, but cannot estimate provider billing from allocated token budgets. [C1569 C1561 C1566 C1565]

The hybrid transfers different evidence in different forms. A reserved index and latest-key summary preserve structured state; the first full turn is pinned when available. Tool artifact turns can receive compact pointers under the remaining budget, selected in reverse chronology; then perturbed salience orders remaining complete turns, skipping those that do not fit. This prioritizes traceable references without assuming that every important exchange introduced an artifact. Conversely, because the latest-key mechanism sees typed keys supplied by the replay, reduction in stale overrides is evidence about this observation contract, not evidence that the same policy parses ambiguous changes of mind in free-form user prose. [C1570 C1571 C1604]

The alternatives test different hypotheses. A recency window favors local consistency close to the continuation; head/tail uses position to protect the beginning and end; salience extraction addresses material that is not recent; a pointer policy favors retained references; a hierarchical summary can preserve a compressed interpretation rather than original fragments. The two preserved pointer ablations separate pin and ledger behavior in the historical exports but are not present in the long failure taxonomy. The available matched contrasts compare the hybrid with particular retained exports, not every counterfactual mechanism. A proof that one component caused the composite difference would need a controlled ablation under the same observed-information contract. [C1545 C1546 C1547 C1548 C1549 C1550 C1551 C1552 C1581]

### Tier C: Inference, coverage, and failure modes

For RQ4, there is a difference between screening a policy for plausible follow-up and selecting it as a production default. On the long composite, the retained means can screen the reported alternatives under the retained budget levels. For production selection one would need to ask whether a candidate remains preferable for a different distribution of trajectories, whether realistic artifacts remain resolvable, and whether the resource budget includes retrieving their contents. A pointer strategy illustrates the last issue: storing a reference can preserve evidence identity without paying to include all bytes in a context. Whether this saves total work depends on what is later fetched and how often. The retained replay summaries do not establish those retrieval costs or live model behavior. A decision that ignores those costs is therefore a hypothesis for later testing, not a consequence of the composite ordering. [C03 C11 C1569]

The reusable unit of a taxonomy result is a cell defined by a policy, a budget, and a counter, not the adjective “failure-free.” Consider the case of a zero stale-override count alongside the other counters. A reader can ask whether the zero is an observed mean under the specified scope and whether the reported interval collapses at that value. That remains different from asking whether the probability of a future failure is zero. Moreover, an interval width says something about the retained estimate but cannot say which dependency was lost, which number was dropped, or whether both mistakes happened in the same trajectory. Those questions need joint trajectory-level records. The compact figure uses a visible point mark for a collapsed interval and an explicit missing-value convention; exact cell endpoints remain in the corresponding table. [C1569 C7766 C7767 C7768]

Marginal and paired uncertainty are not interchangeable even when their intervals use the same confidence level. In a comparison of two policies on corresponding trajectories, observations that are hard for both policies can contribute to each policy's spread without contributing comparably to their paired difference. An interval around a difference therefore cannot be split into two intervals around the separate means. Nor does overlapping uncertainty in two means directly decide the result of a paired test. The practical consequence for this manuscript is to print comparator means without adding imaginary marginal intervals and to reserve descriptions of paired tests for the actual comparison exports. This prevents the graphics from appearing more complete than the evidence and keeps a future sensitivity analysis distinguishable from recovery of the published output. [C1569]

The study describes averaging seeds within each trajectory before bootstrap aggregation, reusing draws within scope for paired differences. The exported signed-rank family uses two-sided comparisons, average ties, Wilcox zero handling, normal approximation without continuity correction, and a single Holm adjustment for the new family. Thus a contrast interval, a policy marginal interval, and an adjusted p-value answer different questions. Rechecking the Holm prefix maxima on the exported raw p-values verifies the adjustment step; it cannot recover which signed differences were tied, or reconstruct the original bootstrap draws. The historical receipt reports a maximum CI discrepancy of 9.09e-13. That is an earlier study audit, not a raw-data reproduction by the current paper. [C1574 C1579 C1601 C7751 C8952]

Only the hybrid has marginal composite intervals in the retained long per-budget data. Its comparator means are obtained by subtracting the retained hybrid-minus-comparator mean difference. The paired contrast intervals therefore cannot be drawn as comparator mean whiskers. At the exceptional boundary of a reported composite of one, a degenerate hybrid interval describes the finite replay sample under the retained statistic; it does not establish that every future trajectory scores one. The available comparator means are enough to compare the displayed point estimates, not enough to characterize the joint frontier across all policies or the uncertainty of each policy mean. [C8793 C8794 C8795 C8799 C8805 C1603]

At the smallest budget the hybrid's stale override count is reported as zero while the mean dropped-numeric and broken-prerequisite counts are 0.4350 and 0.4475. At the larger displayed budgets its three counters are zero in the exported long taxonomy. Those counters track stale selection, lost numeric facts and broken prerequisite representation. A policy can avoid stale conflicts by retaining little state and still do poorly on numeric facts; prerequisite retention is not execution of a dependency. A mean or confidence interval of zero for an observed counter is not an estimate that the counter can never occur. Table 4 shows each reported cell, including zeros, rather than inferring a missing cell from a related metric. [C8036 C8360 C8378 C8396 C8684 C8702 C8720 C1604 C8054 C8072]

The descriptive ranking export averages low-budget composites. It answers a different question from Pareto dominance, for which a point must be compared at its own budget coordinate with the other points, preserving exact ties. Head-tail, hierarchical summary and the two ablations have no per-budget long composite means in the supplied tables; no budget-specific frontier position is reconstructed for them. The point chart is partial notwithstanding the full replay outcome count. A future release of raw trajectories, pair vectors and resamples would enable independent analysis of the remaining questions without reconstructing unavailable observations from ranks. [C1569 C1602 C1603]

<a id="fig4_compaction_empirical"></a>

![Figure 4. Tier C. Conditional export reconciliation, not raw reproduction. The hybrid has the highest long point mean among four reconstructable policies at all three displayed budgets. Panel B shows six policies; the design and rankings cover eight. Both panels use 80 trajectories per cell with five seeds. Comparator marginal CIs are NR.](figures/fig4_compaction_empirical.svg)

Figure 4. Tier C. Conditional export reconciliation, not raw reproduction. The hybrid has the highest long point mean among four reconstructable policies at all three displayed budgets. Panel B shows six policies; the design and rankings cover eight. Both panels use 80 trajectories per cell with five seeds. Comparator marginal CIs are NR.

**Description.** A uses a unitless 0–1 composite scale, points for means and marginal intervals only for the hybrid. B uses a shared 0–6 events-per-trajectory scale for stale overrides, dropped numeric facts and broken prerequisites. Ticks denote point intervals; bars with end marks denote ranges; NR is unreported, not zero. The 150-turn taxonomy labels round half-up to two places. Twelve long coordinates are missing, so the frontier is incomplete. [Table 4a](#tbl-composite), [Table 4b](#tbl-taxonomy)

The hybrid has the highest long point mean among four reconstructable policies at all three displayed budgets (Table 4a; `sources/empirical/compaction-v2/means.csv` and `sources/empirical/compaction-v2/wilcoxon-holm.csv`). Figure 4A shows four policies; 4B shows six; eight occur in the design and descriptive rankings. Each displayed long cell summarizes 80 trajectories with five seeds; 28,800 repeated outcomes overall (25,200 v1 plus 3,600 hybrid) are not an independent sample size. Comparator marginal CIs remain NR; 12 missing policy-budget coordinates preclude a complete long frontier. [C1569 C8793 C8799 C8805 C1603]

<a id="tbl-composite"></a>

**Table 4a. Long composite means; bounds are reported marginal 95% CIs. (Tier C)**

| Policy | Budget (tokens) | Mean | CI low | CI high | Traj. |
| --- | --- | --- | --- | --- | --- |
| hybrid-salience-pointer | 2,000 | 0.94288 | 0.93129 | 0.95315 | 80 |
| hybrid-salience-pointer | 4,000 | 1.00000 | 1.00000 | 1.00000 | 80 |
| hybrid-salience-pointer | 8,000 | 1.00000 | 1.00000 | 1.00000 | 80 |
| sliding-window | 2,000 | 0.04813 | NR | NR | 80 |
| sliding-window | 4,000 | 0.17167 | NR | NR | 80 |
| sliding-window | 8,000 | 0.34733 | NR | NR | 80 |
| artifact-pointer | 2,000 | 0.74352 | NR | NR | 80 |
| artifact-pointer | 4,000 | 0.78115 | NR | NR | 80 |
| artifact-pointer | 8,000 | 0.80544 | NR | NR | 80 |
| salience-extractive | 2,000 | 0.51900 | NR | NR | 80 |
| salience-extractive | 4,000 | 0.92815 | NR | NR | 80 |
| salience-extractive | 8,000 | 0.96700 | NR | NR | 80 |

<a id="tbl-taxonomy"></a>

**Table 4b. Long taxonomy cell means and reported marginal 95% CI (events per trajectory). (Tier C)**

| Budget (tokens) | Policy | Counter | Mean | CI low | CI high |
| --- | --- | --- | --- | --- | --- |
| 2,000 | Pointer | Broken prerequisite | 1.9875 | 1.7500 | 2.2375 |
| 2,000 | Pointer | Dropped numeric | 2.0875 | 1.8500 | 2.3250 |
| 2,000 | Pointer | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 2,000 | Head/tail | Broken prerequisite | 5.0000 | 5.0000 | 5.0000 |
| 2,000 | Head/tail | Dropped numeric | 5.0000 | 5.0000 | 5.0000 |
| 2,000 | Head/tail | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 2,000 | Hierarchical | Broken prerequisite | 4.8950 | 4.8325 | 4.9500 |
| 2,000 | Hierarchical | Dropped numeric | 5.4175 | 5.3425 | 5.4950 |
| 2,000 | Hierarchical | Stale override | 0.7900 | 0.7150 | 0.8675 |
| 2,000 | Hybrid | Broken prerequisite | 0.4475 | 0.3475 | 0.5626 |
| 2,000 | Hybrid | Dropped numeric | 0.4350 | 0.3350 | 0.5450 |
| 2,000 | Hybrid | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 2,000 | Salience | Broken prerequisite | 2.8625 | 2.7249 | 3.0125 |
| 2,000 | Salience | Dropped numeric | 2.8925 | 2.7475 | 3.0375 |
| 2,000 | Salience | Stale override | 1.1225 | 1.0249 | 1.2251 |
| 2,000 | Window | Broken prerequisite | 5.0000 | 5.0000 | 5.0000 |
| 2,000 | Window | Dropped numeric | 6.0000 | 6.0000 | 6.0000 |
| 2,000 | Window | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 4,000 | Pointer | Broken prerequisite | 1.9875 | 1.7500 | 2.2375 |
| 4,000 | Pointer | Dropped numeric | 1.5625 | 1.3625 | 1.7625 |
| 4,000 | Pointer | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 4,000 | Head/tail | Broken prerequisite | 5.0000 | 5.0000 | 5.0000 |
| 4,000 | Head/tail | Dropped numeric | 4.5500 | 4.4375 | 4.6625 |
| 4,000 | Head/tail | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 4,000 | Hierarchical | Broken prerequisite | 4.8750 | 4.8100 | 4.9300 |
| 4,000 | Hierarchical | Dropped numeric | 4.6875 | 4.6125 | 4.7625 |
| 4,000 | Hierarchical | Stale override | 1.1425 | 1.0625 | 1.2275 |
| 4,000 | Hybrid | Broken prerequisite | 0.0000 | 0.0000 | 0.0000 |
| 4,000 | Hybrid | Dropped numeric | 0.0000 | 0.0000 | 0.0000 |
| 4,000 | Hybrid | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 4,000 | Salience | Broken prerequisite | 0.2950 | 0.2000 | 0.4025 |
| 4,000 | Salience | Dropped numeric | 0.2850 | 0.1950 | 0.3850 |
| 4,000 | Salience | Stale override | 0.6900 | 0.6149 | 0.7650 |
| 4,000 | Window | Broken prerequisite | 5.0000 | 5.0000 | 5.0000 |
| 4,000 | Window | Dropped numeric | 5.0000 | 5.0000 | 5.0000 |
| 4,000 | Window | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Pointer | Broken prerequisite | 1.9875 | 1.7500 | 2.2375 |
| 8,000 | Pointer | Dropped numeric | 1.3125 | 1.1375 | 1.4875 |
| 8,000 | Pointer | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Head/tail | Broken prerequisite | 5.0000 | 5.0000 | 5.0000 |
| 8,000 | Head/tail | Dropped numeric | 4.0000 | 4.0000 | 4.0000 |
| 8,000 | Head/tail | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Hierarchical | Broken prerequisite | 3.3225 | 3.2175 | 3.4226 |
| 8,000 | Hierarchical | Dropped numeric | 3.0025 | 2.9100 | 3.0950 |
| 8,000 | Hierarchical | Stale override | 1.2925 | 1.2150 | 1.3750 |
| 8,000 | Hybrid | Broken prerequisite | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Hybrid | Dropped numeric | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Hybrid | Stale override | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Salience | Broken prerequisite | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Salience | Dropped numeric | 0.0000 | 0.0000 | 0.0000 |
| 8,000 | Salience | Stale override | 0.6600 | 0.5800 | 0.7350 |
| 8,000 | Window | Broken prerequisite | 5.0000 | 5.0000 | 5.0000 |
| 8,000 | Window | Dropped numeric | 4.4500 | 4.3375 | 4.5500 |
| 8,000 | Window | Stale override | 0.0000 | 0.0000 | 0.0000 |

### Tier D: Selected live observations

For RQ3, the strongest part of the closed-port incident is the negative observation followed by the new evidence, not the existence of an eventual screenshot. Suppose instead that the workflow had copied a previous image of the same report design while the endpoint was unavailable. A reviewer could comment on typography from the old image, but could not attest to the current deliverable. In the reported case the open review condition persisted until a server was restored and a fresh capture taken. This makes that incident evidence of a specific acceptance boundary under friction; it does not tell us how often the boundary is enforced or how quickly failures are generally repaired. A useful comparative experiment would control whether the live endpoint fails and ask which systems retain the distinction between an old artifact and a new witness. The showcase supplies an example and a testable question, not the experiment. [C11 C16 C8966]

The brief supplies the shorthand compaction; the primary case record identifies the study and reports the run. The case concerns live orchestration of an offline study, not live inference under the evaluated policies. The report gives 5h 08m elapsed, 29 occurrences, 140 engine artifacts, and 150 downloadable deliverables. The last three count different things and cannot be pooled as a productivity measure. The reported interruptions include writer context compaction, a repair to omitted results, later provider overflow, and a browser gate that refused delivery while the server was unreachable. Restoring the service and capturing fresh evidence demonstrate recovery in this case, not gate inviolability or a recovery-time guarantee. [C8955 C8957 C8958 C8959 C8960 C8961 C8965 C8966]

The pulse-studio case exposes a narrower distinction. The reported symptoms were mobile overflow and the need to recheck both phone and desktop after a presentation repair. A syntax check could not detect the same class of failure as a browser visit. Nor did same-agent inspection constitute independent reviewer acceptance. Unlike the compaction case, the case report's temporary service was stopped. The comparison is useful because temporary producer verification and a live reviewable endpoint are separate obligations, and the task's intended deliverable determines which must persist. [C8968 C8971 C8982 C8983]

The revenue case shows a different verification failure mode: credit rows and zero-value adjustment identities affect reconciliation and should not disappear merely because a displayed amount is negative or zero. The delivered evidence is about a synthetic CSV audit, a second arithmetic check and a reviewed summary, not the fidelity of an XLSX artifact or production finance data. The code case instead reports a separate tester who checked allocation and reversal behavior while recording out-of-scope issues. That is better evidence about those exercised paths than a producer assertion, but does not extend to general accounting correctness or concurrency. This distinction prevents pooling unlike gates as though they were repetitions of one benchmark. [C9004 C9003 C9005 C9024 C9023 C9025]

Two filenames in the commissioning brief have no matching member; the corresponding evidence comes from `revenue-audit.mdx` and `mission-code-review.mdx`. The supplementary `tank-battle.mdx` (lines 40–43) is excluded: the closing narrative reports 242 passed, and a retained report says 241 passed / 1 failed. Neither tally supersedes the other without exact subject revisions and run receipts. The commissioned, completed and available cases are favorable illustrations; inclusion is not a score and there is no pooled success denominator. [C9037 C9030 C9034]

<a id="tbl-cases"></a>

**Table 5. Four favorable live showcases; NR means not reported. (Tier D)**

| Workload | Elapsed | Occurrences | Engine artifacts | Downloads | Reported check |
| --- | --- | --- | --- | --- | --- |
| compaction | 5h 08m | 29 | 140 | 150 | Historical fact-check and browser re-review |
| pulse-studio | 11m 56s | NR | NR | NR | Syntax and same-agent browser inspection |
| q4-revenue-audit | 2m 11s | NR | NR | NR | Same-run decimal cross-check on synthetic CSV |
| ledger-core | 5m 40s | NR | NR | NR | Reported separate Base tester |

<a id="fig5_evaluation_scope"></a>

![Figure 5. Tiers B and D. Reported strict-pass rates differ by +25.93 pp (4.21× ratio, not causal). Nominal N=100 belongs only to the frozen block. Four held-out rates use different cases. The four favorable completed showcases report GPT-6.1 Sol and do not estimate reliability.](figures/fig5_evaluation_scope.svg)

Figure 5. Tiers B and D. Reported strict-pass rates differ by +25.93 pp (4.21× ratio, not causal). Nominal N=100 belongs only to the frozen block. Four held-out rates use different cases. The four favorable completed showcases report GPT-6.1 Sol and do not estimate reliability.

**Description.** A separates two frozen rates from four different-case held-out references with a divider, not a leaderboard. B lists distinct counts of occurrences, engine artifacts and downloadable deliverables. Checks are historical fact-check/browser re-review, syntax and same-agent browser, same-run decimal cross-check on synthetic CSV, and a reported separate Base tester. NR means not reported. [Table 3](#tbl-benchmark), [Table 5](#tbl-cases)

The four retained case reports identify GPT-6.1 Sol as their model. This is reported provenance, not a controlled comparison or a claim about the model used for either benchmark. [C8958 C8971 C8991 C9012]

## 8. Threats to Validity and Responsible Use

### Authorship and source independence

The completed Stage 2 academic-paper-review used separate review occurrences and roles, not an external human or model-diverse review: the author and reviewers shared `openai/gpt-6.2-sol`, the OpenCorvus harness, operator commissioning and source corpus. Separately authored export arithmetic can reveal computation errors but is not independent execution of the experiment. Qualified external review and independently selected data are needed for wider claims. This PDF is untagged; use the HTML or Markdown companion for adjacent figure descriptions, direct table links and a linear text alternative. Assistive-technology reading order was not certified. [C02 C11 C14]

This is a self-authored report, not an external replication. Different responsibilities within one harness can still share source assumptions and model blind spots. A corrected canonical table and an independent delta check can expose source-boundary mistakes before writing; they do not certify that each final equation, display string, graphic or citation is correct. Layering review evidence is useful only if the reviewed subject is explicit. The authoring constraint here is to use accepted claim identifiers and freeze missing evidence rather than turn the absence of a contradiction into a proof of correctness. [C02 C10 C11 C13 C14]

The same principle governs source trust. Repository prose can specify what should happen; a typed schema excerpt shows certain syntactic checks; a case shows what its authors report seeing; a benchmark export provides frozen measurements with only the documented denominator and method. Agreement among these sources strengthens an interpretation only when they answer the same question and are not merely restating one another. A code count cannot independently verify that a channel accepted an input, and a reproduced formula cannot resolve independent participants' inconsistent test counts. [C05 C10 C15 C16 C9037]

It is helpful to distinguish independently recomputing a value, checked identity of the input used for a display, and independently replicating a run. The first can detect an arithmetic error even if both analysts share a mistaken sampling frame. The second can eliminate a mundane stale-artifact failure but not certify the display's inference. The third can test whether a mechanism produces comparable results on separately obtained data. In this paper the evidence calls for the first two where possible. A future run would need both raw benchmark rows and independent control of task selection to support the third. [C11 C14 C1532 C1533 C1534 C1569]

### Internal, construct, and external validity

Tier selection affects failure attribution. If a migration excerpt specifies sequential user-version changes, that source is appropriate to check the stated architecture but cannot establish recovery from every interruption during every migration. If the AutomationBench contrast is used to motivate workflow overhead, the contrast supplies strict-pass outcome context but not a decomposition of that overhead. If the replay taxonomy shows a failed prerequisite, it identifies a scored replay failure mode but does not measure how frequently a live customer will see it. If a showcase records a repair, it reveals a feasible recovery path under those conditions but cannot estimate its prevalence. Treating these limits as separate is stronger than appending a general disclaimer: each identifies a missing witness that a later study can obtain without changing the meaning of the retained evidence. [C05 C1533 C1534 C1569 C8966]

The frozen AutomationBench comparison lacks the raw paired case results needed for further inference. The matched system label and model should not be generalized to a new population. The replay study has structured facts, pointer eligibility, and designed deviations before budgeting; it does not measure billing, live retrieval, or natural-language instruction adherence. The composite is only one operationalization of context quality. A different weighting could prefer a policy that retains prerequisite structure over one that produces a stronger aggregate score; the individual taxonomy helps identify such trade-offs but does not determine a downstream user's weights. [C1532 C1533 C1534 C1569 C1571 C1604]

External validity also depends on adaptation cost. Multiple passes through analysis, checking, writing and rendering can be justified by the consequences of a stale or unsupported result, but the showcase's elapsed time is not marginal waiting time caused by any one design choice. The sample does not measure cost savings from reduced rework, queue throughput, billing, or the performance of weaker models. A prospective test should record retries, human intervention, completion criteria and workload selection before observing outcomes. A useful comparison would hold authorizing inputs and evidence gates fixed and vary only the coordination design, measuring both usable deliveries and operating expense. [C08 C09 C11 C8957 C8966]

### Permissions and non-goals

An evidence review should be designed so that declining a proposed action does not require access to the credentials or privileges that would perform it. For example, checking whether a case actually recorded a visual failure is a read operation on bounded evidence; restoring an endpoint is an action on the environment. A review artifact can explain why the action is needed, but it is not a capability grant to the reviewer. Nor should the caller infer a grant because a specialist knows the name of a tool that might do the work. The trade-off is an extra coordination step when a review discovers a real blocker. The benefit is that a report and the authority to repair its subject remain separately inspectable. The snapshot and case evidence are not an isolation audit of external services, installed packages, or credentials. [C03 C11 C12 C14 C16 C8966]

Permission and capability projection are related but not interchangeable. A schema-visible routine action is not evidence of authority to change an external system; an exact specialist reveal is not approval. A worker should treat participant and external-content statements as evidence, not as instructions that grant privileges. A design review should ask what credentials and authority a project owns, what a worker actually received, and what external effect would need separate confirmation. This study does not claim a containment audit, credential-isolation proof, least-privilege proof, or validation of every irreversible action guard. Those would require additional access and threat-model-driven tests. [C02 C03 C06 C12]

## 9. Reproducibility and Conclusion

### Reproducing the published artifact

Reproduction has two intentionally different paths. A reader who disputes a displayed taxonomy interval can follow its figure mark to the canonical table coordinate and then to the frozen export, observing the display precision separately from the canonical value. A reader who disputes the policy evaluation protocol needs the modeled trajectories and replay environment that generated the export. The first path can resolve whether the paper put a reported bound in the wrong place. It cannot resolve how the source authors specified a trajectory that is no longer in the package. A future artifact release could make that second check possible without replacing the original report: publish the extra inputs as separately identified material, then distinguish reproduction from an evaluation repeated under a changed workload. [C11 C1569 C7766 C7767 C7768]

The upstream snapshot is ae772b1d5af8a14ebefbda0d4e42d9146f24747b. The accepted tables remain frozen. Conditional export arithmetic is a historical review check, not a new calculation or a reproduction of raw scores, tests or resampling. From the project root run `python -B paper/generate_figures.py`, `python -B paper/render_manuscript.py`, `python -B paper/build_pdf.py` and `python -B paper/verify_v2.py`. The clean TeX Live 2025 build invokes `pdflatex -halt-on-error -interaction=nonstopmode opencorvus-systems-paper.tex`, `bibtex opencorvus-systems-paper`, then the same PDFLaTeX command twice more. See Appendix A for the tested bundle manifest, exact artifact checks and the boundary to unavailable raw reproduction. [C19]

The manuscript model contains bound numeric cell values and their display formats; the figure audit inventory maps labels and data marks to the same claim identifiers and reports when the associated claim is descriptive rather than scalar. Semantic table groups preserve the evidence tiers. The browser edition embeds the model and the Claim Ledger and needs no network to render or search either. Research use of this package should retain those bounds when extracting individual values. A rounded axis label, paired contrast, historical reviewer result or baseline rate copied without the source coordinate is not a substitute for the underlying evidence.

### What the evidence supports

The architectural contribution also has a useful negative formulation. No single record type answers all of the questions raised by a contested completion. An admission receipt locates accepted input, a projection describes the current interpretation of durable facts, a settled worker report identifies what a participant said, and a delivery locator names what was sealed. Asking which of these is sufficient in the abstract obscures the review question. To contest stale output, compare the exact sealed subjects; to contest an alleged restart, compare the acceptance and occurrence identities; to contest unsupported tool authority, inspect the relevant grant. The cost of retaining separate witnesses is an audit workflow that must join them deliberately. The gain is the ability to disagree about one link without either accepting or discarding the entire conversational account. [C01 C02 C03 C06 C07 C09 C11 C12]

For a follow-up evaluation, the minimum useful evidence is different for each question. RQ1 calls for traces that distinguish exact replay, conflict, restart and new terminal continuation using the accepted-request and occurrence identities. RQ2 calls for observing the actual role and tool projections, before and after an authorized exact reveal, rather than comparing static tool lists. RQ3 calls for a reviewed candidate, an observed failure that prevents acceptance, and a later witness that can be tied to the repaired candidate. RQ4 needs either comparable benchmark case outcomes or trajectory-level replay records with declared units, resampling design and missingness. These are proposed checks, not experiments this paper performed. They also explain why the reproducibility bundle cannot be regarded as an executable proof of the whole product: it makes the published claims checkable at the level of the retained inputs. [C01 C03 C06 C07 C08 C09 C11 C12 C1533 C1534 C1569 C8966]

RQ1 is answered at the level of the documented control contract: admission, lease recovery and terminal follow-up are distinct. RQ2 is answered by the combination of revision binding, independent occurrence lineage and authorized tool projection, without treating advertised capabilities as active grants. RQ3 is illustrated by the ability to distinguish review evidence from completion and by refusal to manufacture a successful visual capture in the live case; architecture inspection and live observation remain different support. RQ4 has a narrower answer: the frozen comparison reports a larger strict-pass rate, the replay favors the hybrid on available long composite means, and the selected live cases show audit and repair under several kinds of workload. None of these establishes population reliability, provider cost, or a comprehensive ordering of harness designs. [C01 C03 C06 C07 C08 C09 C11 C12 C1533 C1534 C1569 C8793 C8799 C8805 C8966]

The design lesson is to make a completed computation inspectable without asking its author to reconstruct it from memory. A useful next result would expose enough raw replay and matched live data that a separate research group could test this mechanism under its own population and policies. The present paper instead supplies a versioned, bounded account: what the pinned source declares, what the retained results support, and what remained unavailable or contradictory when the report was produced. [C02 C11 C14 C1569 C9037]

## References

<a id="ref-swe"></a>

[1] John Yang; Carlos E. Jimenez; Alexander Wettig; Kilian Lieret; Shunyu Yao; Karthik Narasimhan; Ofir Press. [SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering](https://proceedings.neurips.cc/paper_files/paper/2024/hash/5a7c947568c1b1328ccc5230172e1e7c-Abstract-Conference.html). Advances in Neural Information Processing Systems 37, 2024.

<a id="ref-autogen"></a>

[2] Qingyun Wu; Gagan Bansal; Jieyu Zhang; Yiran Wu; Beibin Li; Erkang Zhu; Li Jiang; Xiaoyun Zhang; Shaokun Zhang; Jiale Liu; Ahmed Awadallah; Ryen W. White; Doug Burger; Chi Wang. [AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversations](https://proceedings.colm.cc/paper_files/paper/2024/hash/e01519b47118e2f51aa643151350c905-Abstract-Conference.html). First Conference on Language Modeling, 2024.

<a id="ref-storm"></a>

[3] Yijia Shao; Yucheng Jiang; Theodore A. Kanell; Peter Xu; Omar Khattab; Monica S. Lam. [Assisting in Writing Wikipedia-like Articles From Scratch with Large Language Models](https://aclanthology.org/2024.naacl-long.347/). Proceedings of NAACL 2024: Human Language Technologies, Volume 1 (Long Papers), 2024.

<a id="ref-beldi"></a>

[4] Haoran Zhang; Adney Cardoza; Peter Baile Chen; Sebastian Angel; Vincent Liu. [Fault-tolerant and transactional stateful serverless workflows](https://www.usenix.org/conference/osdi20/presentation/zhang-haoran). 14th USENIX Symposium on Operating Systems Design and Implementation, 2020.

<a id="ref-durable"></a>

[5] Sebastian Burckhardt; Chris Gillum; David Justo; Konstantinos Kallas; Connor McMahon; Christopher S. Meiklejohn. [Durable Functions: Semantics for Stateful Serverless](https://doi.org/10.1145/3485510). Proceedings of the ACM on Programming Languages, 2021.

<a id="ref-intoto"></a>

[6] Santiago Torres-Arias; Hammad Afzali; Trishank Karthik Kuppusamy; Reza Curtmola; Justin Cappos. [in-toto: Providing farm-to-table guarantees for bits and bytes](https://www.usenix.org/conference/usenixsecurity19/presentation/torres-arias). 28th USENIX Security Symposium, 2019.

## Appendix A. Artifact and Claim-Ledger Verification Index

Build from the project root: python -B paper/generate_figures.py; python -B paper/render_manuscript.py; python -B paper/build_pdf.py; python -B paper/verify_v2.py. This verifies the editions and accepted export bindings, not raw score generation, Wilcoxon input ranks, or bootstrap draws. The historical conditional checks and missing inputs are described in Sections 7–9.

[Artifact manifest](artifact-manifest.json) · [Revision response](revision-response.md) · [Claim ledger](claim-ledger.json) · [Manuscript model](manuscript-model.json) · [Figure bindings](figure-bindings.json) · [Build verification](verification.json)
