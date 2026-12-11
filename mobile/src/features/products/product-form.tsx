import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Image } from 'expo-image';
import { Camera, Plus, Trash2 } from 'lucide-react-native';
import { ApiError, uploadImage } from '@/api/client';
import { isValidAmount } from '@/lib';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { useCreateProduct, useUpdateProduct } from '@/features/products/api';
import { useCatalogueOptions } from '@/features/pickers/api';
import type { ProductDetail } from '@/api/types';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, IconButton, UText } from '@/components/ui/primitives';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Badge, Sheet, Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';
import { cn } from '@/lib/cn';

type VariantRow = {
  key: string;
  id?: string | null;
  sku: string;
  sellingPrice: string;
  purchaseCost: string;
  isActive: boolean;
  attributeValueIds: Record<string, string>;
};

type FormState = {
  title: string;
  baseSku: string;
  productType: 'REGULAR' | 'VARIANT';
  categoryId: string;
  brandId: string;
  description: string;
  sellingPrice: string;
  discountPrice: string;
  purchaseCost: string;
  lowStockThreshold: string;
  primaryImage: string;
  attributeIds: string[];
  variants: VariantRow[];
};

function money(v: string | null | undefined): string {
  return v == null ? '' : String(v);
}

/**
 * Product create/edit form.
 *
 * Regular products keep a single SKU; variant products pick attribute axes and
 * either generate the combination matrix or add variants manually. Variant SKUs
 * must differ from the base SKU (backend rule), and cost fields are only
 * offered with the costs.view permission.
 */
export function ProductForm({ mode, detail }: { mode: 'create' | 'edit'; detail?: ProductDetail }) {
  const me = useAuth((s) => s.me);
  const canCost = can(me, 'costs.view');
  const catalogue = useCatalogueOptions();
  const createProduct = useCreateProduct();
  const updateProduct = useUpdateProduct(detail?.product.id ?? '');

  const initial: FormState = useMemo(() => {
    const product = detail?.product;
    if (!product) {
      return {
        title: '',
        baseSku: '',
        productType: 'REGULAR',
        categoryId: '',
        brandId: '',
        description: '',
        sellingPrice: '',
        discountPrice: '',
        purchaseCost: '',
        lowStockThreshold: '',
        primaryImage: '',
        attributeIds: [],
        variants: [],
      };
    }
    const attributeIds =
      product.attributes
        ?.map((entry) => (entry as { attributeId?: string }).attributeId)
        .filter((value): value is string => Boolean(value)) ?? [];
    return {
      title: product.title,
      baseSku: product.baseSku,
      productType: product.productType,
      categoryId: product.category?.id ?? product.categoryId ?? '',
      brandId: product.brand?.id ?? product.brandId ?? '',
      description: money(product.description),
      sellingPrice: money(product.sellingPrice),
      discountPrice: money(product.discountPrice),
      purchaseCost: money(product.purchaseCost),
      lowStockThreshold: product.lowStockThreshold != null ? String(product.lowStockThreshold) : '',
      primaryImage: money(product.primaryImage),
      attributeIds,
      variants:
        product.productType === 'VARIANT'
          ? (product.variants ?? []).map((variant) => ({
              key: variant.id,
              id: variant.id,
              sku: variant.sku,
              sellingPrice: money(variant.sellingPrice),
              purchaseCost: money(variant.purchaseCost),
              isActive: variant.isActive ?? true,
              attributeValueIds: Object.fromEntries(
                (variant.attributes ?? []).map((entry) => [entry.attributeId, entry.attributeValueId]),
              ),
            }))
          : [],
    };
  }, [detail]);

  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const patch = (values: Partial<FormState>) => setForm((current) => ({ ...current, ...values }));

  const attributes = catalogue.data?.attributes ?? [];
  const selectedAttributes = attributes.filter((attribute) => form.attributeIds.includes(attribute.id));

  const generateVariants = () => {
    if (selectedAttributes.length === 0) {
      // One default variant, SKU must differ from the base SKU.
      patch({
        variants: [
          {
            key: 'default',
            id: form.variants[0]?.id ?? null,
            sku: form.variants[0]?.sku ?? `${form.baseSku || 'SKU'}-1`,
            sellingPrice: form.variants[0]?.sellingPrice ?? form.sellingPrice,
            purchaseCost: form.variants[0]?.purchaseCost ?? form.purchaseCost,
            isActive: true,
            attributeValueIds: {},
          },
        ],
      });
      return;
    }
    // Cartesian product of the selected axes.
    let combos: Array<{ sku: string; attributeValueIds: Record<string, string>; sellingPrice: string; purchaseCost: string; isActive: boolean; key: string }> = [
      { sku: '', attributeValueIds: {}, sellingPrice: form.sellingPrice, purchaseCost: form.purchaseCost, isActive: true, key: 'c0' },
    ];
    for (const axis of selectedAttributes) {
      const next: typeof combos = [];
      for (const combo of combos) {
        for (const value of axis.values) {
          next.push({
            ...combo,
            key: `${combo.key}-${value.id}`,
            attributeValueIds: { ...combo.attributeValueIds, [axis.id]: value.id },
          });
        }
      }
      combos = next;
    }
    patch({
      variants: combos.map((combo, index) => ({
        key: combo.key,
        id: null,
        sku: `${form.baseSku || 'SKU'}-${index + 1}`,
        sellingPrice: combo.sellingPrice,
        purchaseCost: combo.purchaseCost,
        isActive: true,
        attributeValueIds: combo.attributeValueIds,
      })),
    });
  };

  const pickImage = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.8,
      allowsEditing: true,
      aspect: [1, 1],
    });
    if (result.canceled || !result.assets[0]) return;
    setUploading(true);
    setSubmitError(null);
    try {
      const { url } = await uploadImage(result.assets[0].uri);
      patch({ primaryImage: url });
    } catch (error) {
      setSubmitError(error instanceof ApiError ? error.message : 'Image upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const validate = (): boolean => {
    const next: Record<string, string> = {};
    if (form.title.trim().length < 2) next.title = 'Enter a product title';
    if (!/^[A-Za-z0-9._-]{2,}$/.test(form.baseSku.trim())) next.baseSku = 'Letters, numbers, dot, dash or underscore (min 2)';
    if (!form.categoryId) next.categoryId = 'Choose a category';
    if (!isValidAmount(form.sellingPrice, { required: true })) next.sellingPrice = 'Enter a valid price';
    if (form.discountPrice && !isValidAmount(form.discountPrice)) next.discountPrice = 'Enter a valid amount';
    if (form.purchaseCost && !isValidAmount(form.purchaseCost)) next.purchaseCost = 'Enter a valid amount';
    if (form.productType === 'VARIANT') {
      const skus = form.variants.map((variant) => variant.sku.trim().toUpperCase());
      if (form.variants.length === 0) next.variants = 'Add at least one variant';
      else if (new Set(skus).size !== skus.length) next.variants = 'Variant SKUs must be unique';
      else if (skus.includes(form.baseSku.trim().toUpperCase())) next.variants = 'Base SKU must differ from variant SKUs';
      else if (form.attributeIds.length > 0 && form.variants.some((variant) => Object.keys(variant.attributeValueIds).length !== form.attributeIds.length))
        next.variants = 'Each variant needs a value for every attribute axis';
      else if (form.variants.some((variant) => !variant.sku.trim())) next.variants = 'Every variant needs a SKU';
    }
    if (form.discountPrice && Number(form.discountPrice) >= Number(form.sellingPrice)) {
      next.discountPrice = 'Discount must be lower than the selling price';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = async () => {
    setSubmitError(null);
    if (!validate()) return;
    const payload: Record<string, unknown> = {
      title: form.title.trim(),
      baseSku: form.baseSku.trim().toUpperCase(),
      productType: form.productType,
      categoryId: form.categoryId,
      brandId: form.brandId || null,
      description: form.description.trim() || null,
      sellingPrice: form.sellingPrice,
      discountPrice: form.discountPrice || null,
      purchaseCost: canCost ? form.purchaseCost || null : null,
      lowStockThreshold: form.lowStockThreshold ? Number(form.lowStockThreshold) : null,
      isFeatured: false,
      primaryImage: form.primaryImage || null,
      images: form.primaryImage ? [{ url: form.primaryImage, alt: form.title }] : [],
      attributeIds: form.productType === 'VARIANT' ? form.attributeIds : [],
      variants:
        form.productType === 'VARIANT'
          ? form.variants.map((variant) => ({
              id: variant.id ?? undefined,
              sku: variant.sku.trim().toUpperCase(),
              label: null,
              attributeValueIds: variant.attributeValueIds,
              sellingPrice: variant.sellingPrice || null,
              purchaseCost: canCost ? variant.purchaseCost || null : null,
              isActive: variant.isActive,
            }))
          : [],
    };
    try {
      if (mode === 'create') {
        const result = await createProduct.mutateAsync(payload);
        router.replace({ pathname: '/products/[id]', params: { id: result.id } } as never);
      } else if (detail) {
        await updateProduct.mutateAsync({ ...payload, expectedVersion: detail.product.version ?? 0 });
        router.back();
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not save the product.');
      }
    }
  };

  if (catalogue.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title={mode === 'create' ? 'New product' : 'Edit product'} />
        <Spinner />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 bg-background">
      <AppHeader title={mode === 'create' ? 'New product' : 'Edit product'} subtitle={detail?.product.baseSku} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}
        {catalogue.isError && <ErrorState error={catalogue.error} onRetry={() => catalogue.refetch()} compact />}

        <SectionCard title="Basics">
          <Field label="Title" required error={errors.title}>
            <Input value={form.title} onChangeText={(value) => patch({ title: value })} placeholder="Classic Shoe" />
          </Field>
          <Field label="Base SKU" required error={errors.baseSku} hint="Letters, numbers, dot, dash, underscore.">
            <Input
              value={form.baseSku}
              onChangeText={(value) => patch({ baseSku: value.toUpperCase() })}
              autoCapitalize="characters"
              autoCorrect={false}
            />
          </Field>
          <Field label="Product type" required hint="Variant products carry combinations like Size × Colour.">
            <View className="flex-row gap-2">
              {(['REGULAR', 'VARIANT'] as const).map((value) => {
                const active = form.productType === value;
                return (
                  <Pressable
                    key={value}
                    onPress={() => patch({ productType: value, variants: value === 'REGULAR' ? [] : form.variants })}
                    className={cn('flex-1 rounded-xl border px-3 py-2.5 items-center', active ? 'bg-primary border-primary' : 'bg-card border-border')}
                  >
                    <UText className={cn('text-xs font-semibold', active ? 'text-primary-foreground' : 'text-muted-foreground')}>
                      {value === 'REGULAR' ? 'Regular (single SKU)' : 'Variant'}
                    </UText>
                  </Pressable>
                );
              })}
            </View>
          </Field>
          <Field label="Category" required error={errors.categoryId}>
            <Select
              value={form.categoryId || null}
              onChange={(value) => patch({ categoryId: value })}
              options={(catalogue.data?.categories ?? []).map((category) => ({ value: category.id, label: category.name }))}
              placeholder="Choose category"
              searchable
              error={Boolean(errors.categoryId)}
            />
          </Field>
          <Field label="Brand (optional)">
            <Select
              value={form.brandId || null}
              onChange={(value) => patch({ brandId: value })}
              options={(catalogue.data?.brands ?? []).map((brand) => ({ value: brand.id, label: brand.name }))}
              placeholder="Choose brand"
              searchable
            />
          </Field>
          <Field label="Description (optional)">
            <Textarea value={form.description} onChangeText={(value) => patch({ description: value })} maxLength={4000} />
          </Field>
        </SectionCard>

        <SectionCard title="Pricing">
          <Field label="Selling price (BDT)" required error={errors.sellingPrice}>
            <Input value={form.sellingPrice} onChangeText={(value) => patch({ sellingPrice: value })} keyboardType="decimal-pad" />
          </Field>
          <Field label="Discount price (optional)" error={errors.discountPrice}>
            <Input value={form.discountPrice} onChangeText={(value) => patch({ discountPrice: value })} keyboardType="decimal-pad" />
          </Field>
          {canCost ? (
            <Field label="Purchase cost (optional)" error={errors.purchaseCost}>
              <Input value={form.purchaseCost} onChangeText={(value) => patch({ purchaseCost: value })} keyboardType="decimal-pad" />
            </Field>
          ) : (
            <UText variant="caption">Purchase cost fields need the costs.view permission.</UText>
          )}
          <Field label="Low stock threshold (optional)">
            <Input value={form.lowStockThreshold} onChangeText={(value) => patch({ lowStockThreshold: value.replace(/\D/g, '') })} keyboardType="number-pad" />
          </Field>
        </SectionCard>

        <SectionCard title="Image">
          <View className="flex-row items-center gap-3">
            {form.primaryImage ? (
              <Image source={{ uri: form.primaryImage }} style={{ width: 72, height: 72, borderRadius: 14 }} contentFit="cover" />
            ) : (
              <View className="h-[72px] w-[72px] rounded-2xl bg-muted items-center justify-center">
                <UText variant="caption">None</UText>
              </View>
            )}
            <View className="flex-1 gap-2">
              <Button variant="outline" size="sm" loading={uploading} icon={<Camera size={15} color="#101828" />} onPress={pickImage}>
                {form.primaryImage ? 'Replace image' : 'Upload image'}
              </Button>
              {form.primaryImage && (
                <Button variant="ghost" size="sm" labelClassName="text-destructive" onPress={() => patch({ primaryImage: '' })}>
                  Remove
                </Button>
              )}
            </View>
          </View>
        </SectionCard>

        {form.productType === 'VARIANT' && (
          <SectionCard
            title={`Variants (${form.variants.length})`}
            action={
              <Button variant="outline" size="sm" onPress={generateVariants}>
                {form.attributeIds.length > 0 ? 'Generate matrix' : 'Add default'}
              </Button>
            }
          >
            {/* Attribute axes */}
            <View className="gap-1.5">
              <UText variant="label">Attribute axes</UText>
              <View className="flex-row flex-wrap gap-2">
                {attributes.length === 0 && <UText variant="caption">No active attributes yet (Settings → Catalogue).</UText>}
                {attributes.map((attribute) => {
                  const active = form.attributeIds.includes(attribute.id);
                  return (
                    <Pressable
                      key={attribute.id}
                      onPress={() =>
                        patch({
                          attributeIds: active
                            ? form.attributeIds.filter((id) => id !== attribute.id)
                            : [...form.attributeIds, attribute.id],
                        })
                      }
                      className={cn('rounded-full border px-3 py-1.5', active ? 'bg-primary border-primary' : 'bg-card border-border')}
                    >
                      <UText className={cn('text-xs font-semibold', active ? 'text-primary-foreground' : 'text-muted-foreground')}>
                        {attribute.name}
                      </UText>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {errors.variants && (
              <UText variant="caption" className="text-destructive">
                {errors.variants}
              </UText>
            )}

            {form.variants.map((variant, index) => (
              <View key={variant.key} className="rounded-xl border border-border p-3 gap-2">
                <View className="flex-row items-center gap-2">
                  <UText className="font-medium flex-1" numberOfLines={1}>
                    {variant.id ? 'Existing variant' : 'New variant'}
                    {selectedAttributes.length > 0 &&
                      ` · ${selectedAttributes.map((axis) => axis.values.find((value) => value.id === variant.attributeValueIds[axis.id])?.value ?? '—').join(' / ')}`}
                  </UText>
                  <IconButton
                    size="sm"
                    icon={<Trash2 size={16} color="#D92D20" />}
                    onPress={() => patch({ variants: form.variants.filter((_, i) => i !== index) })}
                  />
                </View>
                <View className="flex-row gap-2">
                  <View className="flex-1">
                    <Field label="SKU">
                      <Input
                        value={variant.sku}
                        onChangeText={(value) =>
                          patch({
                            variants: form.variants.map((row, i) => (i === index ? { ...row, sku: value.toUpperCase() } : row)),
                          })
                        }
                        autoCapitalize="characters"
                      />
                    </Field>
                  </View>
                  <View className="flex-1">
                    <Field label="Price">
                      <Input
                        value={variant.sellingPrice}
                        onChangeText={(value) =>
                          patch({ variants: form.variants.map((row, i) => (i === index ? { ...row, sellingPrice: value } : row)) })
                        }
                        keyboardType="decimal-pad"
                      />
                    </Field>
                  </View>
                </View>
                {/* Per-axis value pickers */}
                {selectedAttributes.map((axis) => (
                  <Field key={axis.id} label={axis.name}>
                    <Select
                      value={variant.attributeValueIds[axis.id] ?? null}
                      onChange={(value) =>
                        patch({
                          variants: form.variants.map((row, i) =>
                            i === index ? { ...row, attributeValueIds: { ...row.attributeValueIds, [axis.id]: value } } : row,
                          ),
                        })
                      }
                      options={axis.values.map((value) => ({ value: value.id, label: value.value }))}
                      placeholder="Choose value"
                    />
                  </Field>
                ))}
                <Checkbox
                  checked={variant.isActive}
                  onToggle={(value) =>
                    patch({ variants: form.variants.map((row, i) => (i === index ? { ...row, isActive: value } : row)) })
                  }
                  label="Active"
                />
              </View>
            ))}

            <Button
              variant="ghost"
              size="sm"
              icon={<Plus size={15} color="#1D4ED8" />}
              onPress={() =>
                patch({
                  variants: [
                    ...form.variants,
                    {
                      key: `manual-${Date.now()}`,
                      id: null,
                      sku: `${form.baseSku || 'SKU'}-${form.variants.length + 1}`,
                      sellingPrice: form.sellingPrice,
                      purchaseCost: form.purchaseCost,
                      isActive: true,
                      attributeValueIds: Object.fromEntries(selectedAttributes.map((axis) => [axis.id, axis.values[0]?.id ?? ''])),
                    },
                  ],
                })
              }
            >
              Add variant manually
            </Button>
          </SectionCard>
        )}
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={createProduct.isPending || updateProduct.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          {mode === 'create' ? 'Create product' : 'Save changes'}
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}
