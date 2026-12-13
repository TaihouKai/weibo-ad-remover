// ==UserScript==
// @name         微博广告去质器
// @namespace    http://tampermonkey.net/
// @version      2.2
// @description  去除微博网页版广告（从数据源移除，后续微博会自动补位，不留空白）
// @author       TaihouKai
// @match        https://weibo.com/*
// @updateURL    https://raw.githubusercontent.com/TaihouKai/weibo-ad-remover/main/weibo_ad_remover.user.js
// @downloadURL  https://raw.githubusercontent.com/TaihouKai/weibo-ad-remover/main/weibo_ad_remover.user.js
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
    'use strict';

    // 微博信息流是 vue-virtual-scroller 的 DynamicScroller：每条微博用 translateY 绝对定位，
    // 直接 element.remove() 只会删掉 DOM，位置缓存还在，于是留下一块空白。
    // 正确做法是从 Vue 的响应式数据数组里删掉广告条目，让虚拟列表自己重新排版。

    const AD_KEYWORDS = ['荐读', '推荐', '自主创作', '粉丝头条'];

    // “XXX 关注了”这类由关注的人带出来的推荐微博（卡片顶部标题栏）
    const FOLLOWED_BY_RE = /^\S.{0,40}\s关注了$/;
    const isFollowedByText = (text) => typeof text === 'string' && FOLLOWED_BY_RE.test(text.trim());

    // 根据数据字段判断是否广告
    function isAdData(item) {
        if (!item || typeof item !== 'object') return false;
        return item.isAd == 1 ||
            item.isAd === true ||
            !!item.promotion ||
            item.readtimetype === 'adMblog' ||
            (typeof item.mark === 'string' && item.mark.includes('mark_ad')) ||
            isFollowedByText(item.title && item.title.text);
    }

    // 根据渲染出来的文字判断（兜底，沿用原脚本逻辑）
    function hasAdText(el) {
        if (!el) return false;
        for (const div of el.querySelectorAll('div')) {
            const text = div.textContent.trim();
            if (AD_KEYWORDS.includes(text) || isFollowedByText(text)) return true;
        }
        return false;
    }

    const keyOf = (item) => item && String(item.idstr || item.id || item.mid || '');

    // 遍历 Vue 3 组件树，收集 DynamicScroller 和 DynamicScrollerItem 实例
    function collectComponents() {
        const appEl = document.getElementById('app');
        const rootVNode = appEl && appEl._vnode;
        const scrollers = [];
        const items = [];
        if (!rootVNode) return { scrollers, items };

        const seen = new Set();
        const stack = [rootVNode];
        while (stack.length) {
            const v = stack.pop();
            if (!v || typeof v !== 'object' || seen.has(v)) continue;
            seen.add(v);
            const inst = v.component;
            if (inst) {
                const name = inst.type && (inst.type.name || inst.type.__name);
                if (name === 'DynamicScroller') scrollers.push(inst);
                else if (name === 'DynamicScrollerItem') items.push(inst);
                stack.push(inst.subTree);
            }
            if (Array.isArray(v.children)) {
                for (const c of v.children) stack.push(c);
            }
            if (v.suspense && v.suspense.activeBranch) stack.push(v.suspense.activeBranch);
        }
        return { scrollers, items };
    }

    // 找到 DynamicScroller 背后真正的响应式数据数组（父组件 Scroll 的 data prop）
    function getSourceArrays(scroller) {
        const arrays = [];
        let inst = scroller.parent;
        for (let depth = 0; inst && depth < 3; depth++, inst = inst.parent) {
            const d = inst.props && inst.props.data;
            if (Array.isArray(d) && d.__v_isReactive) arrays.push(d);
        }
        return arrays;
    }

    function removeFromArray(arr, adKeys) {
        let removed = 0;
        for (let i = arr.length - 1; i >= 0; i--) {
            const it = arr[i];
            if (isAdData(it) || adKeys.has(keyOf(it))) {
                arr.splice(i, 1);
                removed++;
            }
        }
        return removed;
    }

    // Vue 不可用时的兜底：只隐藏内容（会留空白，但不会破坏列表）
    function fallbackHide() {
        document.querySelectorAll('div.vue-recycle-scroller__item-view').forEach((el) => {
            const inner = el.firstElementChild;
            if (!inner) return;
            inner.style.visibility = hasAdText(el) ? 'hidden' : '';
        });
    }

    function removeAds() {
        let components;
        try {
            components = collectComponents();
        } catch (e) {
            console.warn('[微博广告去质器] 无法访问 Vue 组件树，使用兜底隐藏', e);
            fallbackHide();
            return;
        }
        if (!components.scrollers.length) {
            if (document.querySelector('div.vue-recycle-scroller__item-view')) fallbackHide();
            return;
        }

        // 已渲染的条目里，凡是带“荐读/推荐”字样的，记下它的 id
        const adKeys = new Set();
        for (const itemInst of components.items) {
            const el = itemInst.vnode && itemInst.vnode.el;
            const data = itemInst.props && itemInst.props.item;
            if (data && el && el.nodeType === 1 && hasAdText(el)) {
                const k = keyOf(data);
                if (k) adKeys.add(k);
            }
        }

        let total = 0;
        for (const scroller of components.scrollers) {
            const sources = getSourceArrays(scroller);
            if (sources.length) {
                for (const arr of sources) total += removeFromArray(arr, adKeys);
            } else if (Array.isArray(scroller.props.items)) {
                total += removeFromArray(scroller.props.items, adKeys);
            }
        }
        if (total > 0) console.log(`[微博广告去质器] 移除 ${total} 条广告`);
    }

    // 节流：DOM 变化后合并执行
    let timer = null;
    function schedule() {
        if (timer) return;
        timer = setTimeout(() => {
            timer = null;
            removeAds();
        }, 150);
    }

    removeAds();

    // 虚拟列表会复用 DOM 节点，所以只要列表区域内有变化就检查一次（已节流）
    new MutationObserver((mutations) => {
        for (const m of mutations) {
            const t = m.target;
            if (t.nodeType === 1 && t.closest && t.closest('.vue-recycle-scroller')) {
                schedule();
                return;
            }
            for (const node of m.addedNodes) {
                if (node.nodeType === 1 && node.querySelector && node.querySelector('.vue-recycle-scroller')) {
                    schedule();
                    return;
                }
            }
        }
    }).observe(document.body, { childList: true, subtree: true });

    // 定时兜底
    setInterval(removeAds, 2000);
})();
