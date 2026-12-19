// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

declare module '@lynx-js/types' {
  interface IntrinsicElements {
    'deal-cover': { id: string; className: string };
  }
}

const offers = [
  [
    '粤港潮楼｜6人餐 · 波士顿龙虾+古法蒸老虎斑+蒜蓉虾',
    '9.3km',
    '平台补贴5.1元',
    '592.9',
    '1722',
    '',
  ],
  [
    '九老汉｜【专享品】【招牌必点】【现炒】桥头火锅',
    '4m',
    '平台补贴12.1元',
    '159.9',
    '235',
    '已售1万+',
  ],
  [
    '蟹仙画宴｜【招牌必点】活雪蟹多吃＋名画美学菜',
    '9km',
    '双人沉浸式晚宴',
    '2888',
    '4046.79',
    '',
  ],
  [
    'Raw Fold 生褶（泗泾招商花园城店）',
    '>30km',
    '♥ 4.8 超赞',
    '4588',
    '5000',
    '新店',
  ],
  [
    '红豆居家（欧尚超市店）｜柔软舒适家居服',
    '2.3km',
    '门店通用代金券',
    '89',
    '100',
    '已售325',
  ],
  [
    '晴里花园｜露台下午茶 · 双人甜品套餐',
    '1.8km',
    '周末可用',
    '128',
    '208',
    '已售870',
  ],
  [
    '春江月｜江南风物 · 时令小宴四人餐',
    '3.1km',
    '平台补贴18元',
    '398',
    '688',
    '已售221',
  ],
  [
    '海鲜小馆｜招牌龙虾焗饭 + 岭南靓汤',
    '680m',
    '午市特惠',
    '118',
    '189',
    '已售2千+',
  ],
] as const;

export function Deal(props: Record<string, unknown>) {
  const position = Number(props['position'] ?? 0);
  const index = position % offers.length;
  const [title, distance, promo, price, original, sales] = offers[index]!;
  return (
    <view className='deal' flatten={false}>
      <view className='media'>
        <deal-cover id={'cover-' + position} className='cover' />
        {index === 1 && (
          <view className='poster hot'>
            <text className='tagline'>桥 头 · 招 牌 必 点</text>
            <text className='headline'>又辣又脆！</text>
          </view>
        )}
        {index === 3 && <text className='brand'>Raw Fold</text>}
        {index === 4 && (
          <view className='poster'>
            <text className='large'>红 豆</text>
            <text className='large'>居 家</text>
            <text className='slogan'>柔 软 舒 适 内 衣</text>
          </view>
        )}
        {index === 2 && <text className='play'>▶</text>}
        <view className='distance'>
          <view className='pin'>
            <view className='dot' />
          </view>
          <text className='km'>{distance}</text>
        </view>
        {index === 3 && <text className='ad'>广告</text>}
      </view>
      <view className='info'>
        <text className='title' text-maxline='2'>{title}</text>
        <view className='price-row'>
          <text className='promo'>{promo}</text>
          {index === 3 && <text className='new'>新店</text>}
        </view>
        {index === 3
          ? (
            <view className='coupon'>
              <text className='ticket'>团</text>
              <text className='voucher'>¥4588 5000元代金券</text>
            </view>
          )
          : (
            <view className='price-row'>
              <text className='yuan'>¥</text>
              <text className='amount'>{price}</text>
              <text className='old'>{'¥' + original}</text>
              <text className='sales'>{sales}</text>
            </view>
          )}
      </view>
    </view>
  );
}
