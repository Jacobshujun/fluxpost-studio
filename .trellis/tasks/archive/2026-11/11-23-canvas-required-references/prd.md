# Stop image generation when connected references are missing

## Requirement

The Nov 23 P7 batch continued generating after connected vehicle/paint image processing failed. A connected reference is mandatory for generation; an unconnected reference remains optional.

## Acceptance

- Missing, empty, invalid or failed connected image outputs block image-model execution before provider submission, even when other references or configured URLs exist.
- Errors identify the missing source and input; upstream errors remain available for scoped recovery.
- Complete references, text-only generation, selected Switch Any branches, frozen outputs, iteration and V2 batch execution retain their intended behavior.
- Offline regression checks assert zero provider calls for missing references; full deterministic baseline passes.
- No existing runtime tasks, provider requests or port-3001 activation are changed by development.

## Scope

Canvas runtime guard, isolated regression checks and durable contract/status evidence. Download performance, timeout changes, historical result repair and deployment are separate.
