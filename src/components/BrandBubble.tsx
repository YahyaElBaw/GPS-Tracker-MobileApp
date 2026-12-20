import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { SvgUri } from 'react-native-svg';
import { getCarBrandSlug, isLightHex, resolveCarHexColor } from '../utils/carBrands';

interface Props {
  brand?: string;
  color?: string;
  size?: number;
  active?: boolean;
  selected?: boolean;
}

export default function BrandBubble({
  brand,
  color,
  size = 46,
  active = false,
  selected = false,
}: Props) {
  const [svgError, setSvgError] = useState(false);
  const bgHex = resolveCarHexColor(color);
  const light = isLightHex(bgHex);
  const iconHex = light ? '0B0D1A' : 'FFFFFF';
  const slug = getCarBrandSlug(brand);
  const uri = slug ? `https://cdn.simpleicons.org/${slug}/${iconHex}` : null;
  const fallbackLetter = (brand || 'V').trim().slice(0, 1).toUpperCase() || 'V';
  const iconSize = Math.round(size * 0.54);

  return (
    <View
      style={[
        styles.bubble,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bgHex,
          borderColor: selected
            ? '#6366F1'
            : active
              ? '#10B981'
              : light
                ? 'rgba(15,23,42,0.18)'
                : 'rgba(255,255,255,0.22)',
          borderWidth: selected ? 2.5 : 2,
        },
      ]}
    >
      {uri && !svgError ? (
        <SvgUri
          uri={uri}
          width={iconSize}
          height={iconSize}
          onError={() => setSvgError(true)}
        />
      ) : (
        <Text
          style={[
            styles.letter,
            {
              fontSize: Math.round(size * 0.38),
              color: `#${iconHex}`,
            },
          ]}
        >
          {fallbackLetter}
        </Text>
      )}

      {active && <View style={styles.activeDot} />}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  letter: {
    fontWeight: '800',
  },
  activeDot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#10B981',
    borderWidth: 2,
    borderColor: '#111528',
  },
});
