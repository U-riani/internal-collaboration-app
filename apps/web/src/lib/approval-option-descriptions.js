// Descriptions are indexed in the same order as the option names.
export function alignedOptionDescriptions(options = [], descriptions = []) {
  return options.map((_, index) => descriptions[index] ?? "");
}
export function optionDescriptionMap(options = [], descriptions = []) {
  return new Map(options.map((option, index) => [option, descriptions[index] ?? ""]));
}
export function hasOptionDescriptions(field) {
  return field?.optionDescriptions?.some((description) => Boolean(description.trim())) ?? false;
}
export function matchesOptionSearch(option, description = "", search = "") {
  const query = search.trim().toLocaleLowerCase();
  return option.toLocaleLowerCase().includes(query) || description.toLocaleLowerCase().includes(query);
}
