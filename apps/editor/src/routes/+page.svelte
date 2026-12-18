<script lang="ts">
  import { SurveyEditor } from "@kvesto/editor";
  import { storage, versions } from "$lib/storage";
</script>

<template lang="braceml">
  SurveyEditor storage={storage} library={storage} versions={versions}
</template>
