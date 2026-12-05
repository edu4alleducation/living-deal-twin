// Next's development CSS runtime can finish loading a replacement after the old
// stylesheet has already been detached. Element.remove() safely handles both
// attached and detached links, unlike parentNode.removeChild().
module.exports = function safeCssHmrLoader(source) {
  return source.replace(/\b([\w$]+)\.parentNode\.removeChild\(\1\)/g, "$1.remove()");
};
