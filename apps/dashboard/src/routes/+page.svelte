<script lang="ts">
  import { Dashboard } from "@kvesto/dashboard";
  import { apiOptions, storage } from "$lib/storage";
</script>

<template lang="braceml">
  Dashboard storage={storage} api={apiOptions} theme="auto"
</template>
