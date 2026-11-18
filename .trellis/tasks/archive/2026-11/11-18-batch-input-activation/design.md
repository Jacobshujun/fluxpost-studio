# Design
Schedule JSON owns optional parameter enabled/excludedImageKeys and definition inputControls/allowTextOnlyNodeKeys. Controls identify outer/iteration nodes and optional image edges. Pure shared helpers calculate effective graphs and parameters without mutating originals. Remove inactive edges, disable unused inputs, filter direct images and filter source lists before expansion. Freeze effective graphs and preview identity; preserve legacy wire shape.

Task Canvas is a dedicated view isolated from the workflow autosaver, using the same activation editor as wizard and schedule center. Saves use schedule revisions and invalidate previews. Historical schedules remain read-only with copy-to-edit. Original Canvas remains accessible.

Images use stable asset ids or normalized URLs. Validate required/shared output dependencies after overlays; never auto-bypass. GPT text-only consent is per node. No DB schema change.
