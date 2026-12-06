import { createAnchoredPopup } from './anchored-popup.js';
import { createLocalization } from '../i18n/localization.js';
import { appendRenderedMarkdown } from './rendered-markdown-dom.js';
import { createLucideIcon, LUCIDE_ICONS } from '../icons/lucide-icon.js';

const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

export function createEquationPreviewPopup(parent, {
    resolveImageURL,
    localization = createLocalization(),
    openSourceLocation,
    onSourceNavigationError = () => {},
} = {}) {
    const t = localization.t.bind(localization);
    const anchoredPopup = createAnchoredPopup(parent, {
        className: 'mktero-equation-preview-popup',
        idPrefix: 'mktero-equation-preview-popup',
        viewportPadding: 24,
    });

    return {
        open({ anchor, target, onActivate }) {
            if (!target?.source) return;
            anchoredPopup.open({
                anchor,
                label: t('equation.preview'),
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
                        typeof openSourceLocation === 'function' && target.location
                            ? async () => {
                                anchoredPopup.close();
                                try {
                                    await openSourceLocation(target.location);
                                }
                                catch (error) {
                                    onSourceNavigationError(error);
                                }
                            }
                            : null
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
    openSource
) {
    const content = document.createElementNS(XHTML_NAMESPACE, 'div');
    content.className = 'mktero-equation-preview-content';

    const header = document.createElementNS(XHTML_NAMESPACE, 'div');
    header.className = 'mktero-equation-preview-header';

    const title = document.createElementNS(XHTML_NAMESPACE, 'span');
    title.className = 'mktero-equation-preview-title';
    title.textContent = target.label || translate('equation.preview');
    header.appendChild(title);

    const actions = document.createElementNS(XHTML_NAMESPACE, 'div');
    actions.className = 'mktero-equation-preview-actions';
    if (onJump) {
        const jumpButton = document.createElementNS(XHTML_NAMESPACE, 'button');
        jumpButton.setAttribute('type', 'button');
        jumpButton.className = 'mktero-equation-jump-button';
        jumpButton.textContent = translate('equation.jump');
        jumpButton.addEventListener('click', onJump);
        actions.appendChild(jumpButton);
    }
    if (openSource) {
        const pdfButton = document.createElementNS(XHTML_NAMESPACE, 'button');
        pdfButton.setAttribute('type', 'button');
        pdfButton.className = 'mktero-figure-source-button';
        pdfButton.setAttribute('title', translate('source.viewInPDF'));
        pdfButton.setAttribute('aria-label', translate('source.viewInPDF'));
        pdfButton.appendChild(createLucideIcon(document, LUCIDE_ICONS.externalLink, { size: 15 }));
        pdfButton.addEventListener('click', openSource);
        actions.appendChild(pdfButton);
    }
    header.appendChild(actions);

    const viewport = document.createElementNS(XHTML_NAMESPACE, 'div');
    viewport.className = 'mktero-equation-preview-viewport';
    appendRenderedMarkdown(
        viewport,
        target.source,
        resolveImageURL,
        false,
        translate
    );
    for (const image of viewport.querySelectorAll('img')) {
        image.addEventListener('load', reposition, { once: true });
    }

    content.append(header, viewport);
    return content;
}
