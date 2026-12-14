export default {
  rules: {
    'block-no-empty': true,
    'declaration-block-no-duplicate-properties': true,
    'color-no-invalid-hex': true,
    'property-no-unknown': true,
    'function-calc-no-unspaced-operator': true,
    'no-invalid-position-at-import-rule': true,
    'no-duplicate-selectors': true,
    'custom-property-no-missing-var-function': true,
    'color-no-hex': true,
    'color-named': 'never',
    'declaration-property-value-disallowed-list': {
      '/.*/': ['/\\b(?:rgba?|hsla?|hwb|lch|lab|oklch|oklab|color)\\s*\\(/i'],
      '/^(?:--|(?:margin|padding|gap|row-gap|column-gap|grid-gap|grid-row-gap|grid-column-gap|font-size|border.*radius|inset|scroll-padding|scroll-margin)(?:-|$))/':
        [
          '/(?:^|[^a-z_])(?:[0-9]*\\.)?[0-9]+(?:px|rem|em|pt|pc|ex|ch|cm|mm|in|[sdrl]?v[wh]|vmin|vmax|%)(?![a-z])/i',
        ],
    },
  },
  overrides: [
    {
      files: ['packages/foundation/tokens.css'],
      rules: { 'color-no-hex': null, 'declaration-property-value-disallowed-list': null },
    },
  ],
};
