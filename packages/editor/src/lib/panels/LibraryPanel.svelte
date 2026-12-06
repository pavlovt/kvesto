<script lang="ts">
  import { libraryElement, textOf, type ElementInput, type LibraryItem, type LibraryStorage } from "@kvesto/core";

  let {
    library,
    selected,
    oninsert,
  }: {
    library: LibraryStorage;
    /** The element selected in the designer, which can be saved. */
    selected: ElementInput | null;
    oninsert: (element: ElementInput) => void;
  } = $props();

  let items = $state<LibraryItem[]>([]);
  let error = $state("");
  let name = $state("");
  let busy = $state(false);

  /** What the selected element is called, for the name field: its title, or its id. */
  const suggestion = $derived(
    selected ? (("title" in selected && selected.title ? textOf(selected.title as never) : "") || selected.id) : "",
  );

  async function load() {
    try {
      items = await library.listLibrary();
      error = "";
    } catch (e) {
      error = e instanceof Error ? e.message : "The library could not be loaded";
    }
  }
  $effect(() => {
    void load();
  });

  async function save() {
    if (!selected) return;
    busy = true;
    try {
      await library.saveLibraryItem({ name: name.trim() || suggestion, element: libraryElement($state.snapshot(selected) as ElementInput) });
      name = "";
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : "Could not save to the library";
    } finally {
      busy = false;
    }
  }

  async function remove(item: LibraryItem) {
    try {
      await library.deleteLibraryItem(item.id);
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : "Could not delete the item";
    }
  }
</script>

<template lang="braceml">
  .kv-library class="kv:grid kv:gap-2" {
    p class="kv:m-0 kv:text-ui-muted kv:text-[0.9rem]" 'Questions and panels you saved, to use again in any survey. Conditions are left out when you save, since they point at other questions.'
    .kv-library-save class="kv:flex kv:flex-wrap kv:gap-2 kv:items-center" {
      input.kv-library-name type=text aria-label="Name in the library" placeholder={suggestion || 'Select a question in Design first'} value={name} oninput={(e) => (name = e.currentTarget.value)} disabled={!selected}
      button.kv-library-add type=button class="kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer" onclick={save} disabled={!selected || busy} 'Save the selected question'
    }
    if error {
      p.kv-library-error role=alert class="kv:m-0 kv:text-ui-danger" '{error}'
    }
    if items.length === 0 {
      p.kv-library-empty class="kv:m-0 kv:text-ui-muted" 'The library is empty.'
    } else {
      ul class="kv:m-0 kv:p-0 kv:list-none kv:grid kv:gap-[0.4rem]" {
        each items as item (item.id) {
          li.kv-library-item class="kv:border kv:border-ui-border kv:rounded-md kv:p-[0.5rem] kv:flex kv:flex-wrap kv:gap-2 kv:items-center" data-item={item.id} {
            strong class="kv:me-auto" '{item.name}'
            span class="kv:text-ui-muted kv:text-[0.8rem]" '{item.element.type}'
            button type=button class="kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer" onclick={() => oninsert($state.snapshot(item.element) as ElementInput)} 'Add to survey'
            button type=button class="kv:font-inherit kv:text-[0.85rem] kv:cursor-pointer" aria-label="Delete {item.name} from the library" onclick={() => remove(item)} 'Delete'
          }
        }
      }
    }
  }
</template>
