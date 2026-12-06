import { createAnchoredPopup } from './anchored-popup.js';
import { createLocalization } from '../i18n/localization.js';
import { appendRenderedMarkdown, openRenderedLink } from './rendered-markdown-dom.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

export function createFootnotePreviewPopup(parent, {
    resolveImageURL,
    localization = createLocalization(),
    onOpenInternalLink = null,
} = {}) {
    const t = localization.t.bind(localization);
    const anchoredPopup = createAnchoredPopup(parent, {
        className: 'mktero-footnote-preview-popup',
        idPrefix: 'mktero-footnote-preview-popup',
        viewportPadding: 20,
    });

    return {
        open({ anchor, target, onActivate }) {
            if (!target?.bodyMarkdown) return;
            anchoredPopup.open({
                anchor,
                label: t('footnote.preview'),
                renderContent({ document, reposition }) {
                    return createPreviewContent(
                        document,
                        target,
                        resolveImageURL,
                        reposition,
                        t,
                        onActivate
                            ? () => {
                                anchoredPopup.close();
                                onActivate();
                            }
                            : null,
                        onOpenInternalLink,
                        anchoredPopup.close
                    );
                },
            });
        },
        close: anchoredPopup.close,
        scheduleClose: anchoredPopup.scheduleClose,
        cancelClose: anchoredPopup.cancelClose,
        contains: anchoredPopup.contains,
        destroy: anchoredPopup.destroy,
    };
}

function createPreviewContent(
    document,
    target,
    resolveImageURL,
    reposition,
    translate,
    onJump,
    onOpenInternalLink,
    closePopup
) {
    const content = document.createElementNS(XHTML_NAMESPACE, 'div');
    content.className = 'mktero-footnote-preview-content';

    const header = document.createElementNS(XHTML_NAMESPACE, 'div');
    header.className = 'mktero-footnote-preview-header';

    const badge = document.createElementNS(XHTML_NAMESPACE, 'span');
    badge.className = 'mktero-footnote-preview-badge';
    badge.textContent = translate('footnote.numberLabel', {
        mark: target.label || '',
    });
    header.appendChild(badge);

    if (onJump) {
        const jumpButton = document.createElementNS(XHTML_NAMESPACE, 'button');
        jumpButton.setAttribute('type', 'button');
        jumpButton.className = 'mktero-footnote-jump-button';
        jumpButton.textContent = translate('footnote.jump');
        jumpButton.addEventListener('click', onJump);
        header.appendChild(jumpButton);
    }

    const body = document.createElementNS(XHTML_NAMESPACE, 'div');
    body.className = 'mktero-footnote-preview-body';
    appendRenderedMarkdown(
        body,
        target.bodyMarkdown,
        resolveImageURL,
        false,
        translate
    );
    if (typeof onOpenInternalLink === 'function') {
        body.addEventListener('click', event => {
            openRenderedLink(event, href => {
                closePopup?.();
                onOpenInternalLink(href);
            });
        });
    }
    for (const image of body.querySelectorAll('img')) {
        image.addEventListener('load', reposition, { once: true });
    }

    content.append(header, body);
    return content;
}
